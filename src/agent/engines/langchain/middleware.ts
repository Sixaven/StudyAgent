import { observeExecution } from '../../observability/scope.js';
import { createMiddleware } from 'langchain';
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import {
  freezeData,
  ModelProtocolError,
  type AgentEvent,
  type BusinessFacts,
  type RuntimeTaskState,
  type TaskInput,
  type TaskMessage,
  type TerminationReason,
  type ToolExecutionObservation,
  type ToolCallDelta,
} from '../../contracts.js';
import type { EngineDependencies } from '../contracts.js';
import { resolveLimits, repetitionKey, waitForModel } from '../../runtime/limits.js';
import { ContextOverflow } from '../../runtime/context.js';
import { withModelCall, modelContextOverflow } from '../../context/diagnostics.js';
import {
  langchainMessages,
  modelAction,
} from '../../../infrastructure/models/langchain/messages.js';
import { createReplyProjector } from '../../streaming/reply-projector.js';

export class EngineStop extends Error {
  constructor(readonly reason: TerminationReason) {
    super(reason);
  }
}

export function createExecution(
  input: TaskInput,
  dependencies: EngineDependencies,
  external: AbortSignal,
) {
  const limits = resolveLimits(dependencies.limits);
  const controller = new AbortController();
  const signal = AbortSignal.any([external, controller.signal]);
  const descriptions = dependencies.tools.descriptions(input.scope);
  const observations = new Map<string, ToolExecutionObservation>();
  const seen = new Set<string>();
  const saved = new Set<string>();
  const repetitions = new Map<string, number>();
  const gates = new Map<
    string,
    { previous: Promise<void>; release: () => void; toolIndex: number }
  >();
  const projectors: ReturnType<typeof createReplyProjector>[] = [];
  let projector: ReturnType<typeof createReplyProjector> | undefined;
  let frameworkMessages: BaseMessage[] = [new HumanMessage(input.text)];
  let facts = input.facts;
  let round = 0;
  let calls = 0;
  let stopped: TerminationReason | null = null;
  let acceptingDeltas = false;
  const taskDeadline = performance.now() + limits.taskTimeoutMs;
  let modelDeadline = Infinity;
  const timer = setTimeout(() => stop('deadline'), limits.taskTimeoutMs);

  function stop(reason: TerminationReason): void {
    stopped ??= reason;
    controller.abort();
  }
  function check(): void {
    if (external.aborted) {
      throw new EngineStop('cancelled');
    }
    if (!stopped && performance.now() >= taskDeadline) {
      stop('deadline');
    }
    if (!stopped && performance.now() >= modelDeadline) {
      stop('model_timeout');
    }
    if (stopped) {
      throw new EngineStop(stopped);
    }
  }
  function emit(event: AgentEvent): void {
    observeExecution({ kind: 'agent', event });
    try {
      dependencies.events?.(freezeData(structuredClone(event)));
    } catch {
      /* Observers cannot retry writes. */
    }
  }
  // Framework messages remain the history source. The observation map only enriches tool DTOs
  // and preserves completed writes if cancellation interrupts the tools node before its commit.
  function state(reason: TerminationReason | null = null): RuntimeTaskState {
    const messages: TaskMessage[] = [];
    for (const message of frameworkMessages) {
      if (HumanMessage.isInstance(message)) {
        messages.push({ role: 'user', text: message.text });
      } else if (AIMessage.isInstance(message)) {
        const action = modelAction(message);
        messages.push({ role: 'assistant', action });
        if (action.kind === 'tools') {
          for (const call of action.calls) {
            const observation = observations.get(call.callId);
            if (observation) {
              messages.push({ role: 'tool', observation });
            }
          }
        }
      }
    }
    return freezeData(
      structuredClone({
        input,
        round,
        messages,
        terminationReason: reason,
        ...(facts ? { facts } : {}),
      }),
    );
  }
  function refresh(observation: ToolExecutionObservation): void {
    if (observation.result.status !== 'success') {
      return;
    }
    if (
      descriptions.find((tool) => tool.name === observation.toolName)?.kind === 'write' &&
      dependencies.refreshFacts
    ) {
      const updated: BusinessFacts = dependencies.refreshFacts(observation, state());
      if (
        updated.scope.userId !== input.scope.userId ||
        updated.scope.sessionId !== input.scope.sessionId ||
        !Number.isSafeInteger(updated.stateVersion) ||
        updated.stateVersion < 0 ||
        (facts &&
          (updated.scope.topicId !== facts.scope.topicId ||
            updated.stateVersion < facts.stateVersion))
      ) {
        throw new Error('Invalid business snapshot refresh');
      }
      facts = freezeData(structuredClone(updated));
    }
  }
  const middleware = createMiddleware({
    name: 'studyagent-execution',
    async wrapModelCall(request, handler) {
      check();
      frameworkMessages = request.state.messages;
      if (round >= limits.maxRounds) {
        stop('round_limit');
        check();
      }
      round += 1;
      let context;
      try {
        context = dependencies.buildContext(state(), descriptions);
      } catch (error) {
        if (error instanceof ContextOverflow && error.budget) {
          emit({ type: 'context_overflow', taskId: input.taskId, round, budget: error.budget });
        }
        stop(error instanceof ContextOverflow ? 'context_overflow' : 'runtime_error');
        throw error;
      }
      if (context.budget) {
        emit({ type: 'context_built', taskId: input.taskId, round, budget: context.budget });
      }
      check();
      const messages = langchainMessages(context);
      dependencies.onContext?.(context);
      projector?.close();
      projector = dependencies.reply
        ? createReplyProjector({
            ...dependencies.reply,
            runtimeTaskId: input.taskId,
            round,
            allowedTools: descriptions.map((tool) => tool.name),
          })
        : undefined;
      if (projector) {
        projectors.push(projector);
      }
      modelDeadline = performance.now() + limits.modelTimeoutMs;
      const modelTimer = setTimeout(() => stop('model_timeout'), limits.modelTimeoutMs);
      acceptingDeltas = true;
      try {
        const response = await waitForModel(
          withModelCall(
            {
              context: context,
              round,
              signal: signal,
              budget: dependencies.modelBudget,
              diagnostic: (diagnostic) => {
                emit({ type: 'model_request', taskId: input.taskId, round, diagnostic });
              },
            },
            () =>
              Promise.resolve(
                handler({
                  ...request,
                  messages: messages.slice(1),
                  systemMessage: new SystemMessage(context.system),
                }),
              ),
          ),
          signal,
        );
        check();
        if (!AIMessage.isInstance(response)) {
          throw new ModelProtocolError('Expected model message');
        }
        const action = modelAction(response);
        if (action.kind === 'tools') {
          for (const call of action.calls) {
            if (seen.has(call.callId)) {
              throw new ModelProtocolError('Reused tool call ID');
            }
          }
        }
        projector?.complete(action);
        return response;
      } catch (error) {
        check();
        if (modelContextOverflow(error)) {
          stop('context_overflow');
          throw error;
        }
        stop(error instanceof ModelProtocolError ? 'model_protocol_error' : 'model_error');
        throw error;
      } finally {
        acceptingDeltas = false;
        modelDeadline = Infinity;
        clearTimeout(modelTimer);
      }
    },
    afterModel(current) {
      check();
      frameworkMessages = current.messages;
      const last = frameworkMessages.at(-1);
      if (!AIMessage.isInstance(last)) {
        throw new ModelProtocolError('Expected model message');
      }
      const action = modelAction(last);
      gates.clear();
      let previous = Promise.resolve();
      if (action.kind === 'tools') {
        for (const [toolIndex, call] of action.calls.entries()) {
          let release!: () => void;
          const completion = new Promise<void>((resolve) => {
            release = resolve;
          });
          gates.set(call.callId, { previous, release, toolIndex });
          previous = completion;
          seen.add(call.callId);
        }
      }
    },
    async wrapToolCall(request) {
      const id = request.toolCall.id ?? '';
      const gate = gates.get(id);
      if (!gate) {
        throw new ModelProtocolError('Unscheduled tool');
      }
      await gate.previous;
      try {
        check();
        if (calls >= limits.maxToolCalls) {
          throw new EngineStop('tool_limit');
        }
        const call = { callId: id, name: request.toolCall.name, arguments: request.toolCall.args };
        const key = repetitionKey(call, input.scope, facts?.stateVersion ?? 0);
        const count = repetitions.get(key) ?? 0;
        if (count >= limits.maxRepeatedCalls) {
          throw new EngineStop('repeated_call');
        }
        repetitions.set(key, count + 1);
        calls += 1;
        emit({
          type: 'tool_started',
          taskId: input.taskId,
          round,
          callId: id,
          toolName: call.name,
        });
        const observation = await dependencies.tools.execute(call, {
          scope: input.scope,
          round,
          runtimeTaskId: input.taskId,
          toolIndex: gate.toolIndex,
          operationId: input.scope.requestId + ':demo:' + id,
          signal,
          timeoutMs: limits.toolTimeoutMs,
        });
        observations.set(id, observation);
        projector?.toolResult(id, observation.result.status === 'success');
        emit({ type: 'tool_finished', taskId: input.taskId, observation });
        if (call.name === 'save_step' && observation.result.status === 'success') {
          const data = observation.result.data;
          if (
            data &&
            typeof data === 'object' &&
            !Array.isArray(data) &&
            'id' in data &&
            typeof data.id === 'string' &&
            !saved.has(data.id)
          ) {
            saved.add(data.id);
            emit({ type: 'step_saved', taskId: input.taskId, stepId: data.id });
          }
        }
        refresh(observation);
        check();
        if (observation.result.status === 'success') {
          const delivered = dependencies.afterToolReason?.(state());
          check();
          if (delivered) {
            // End before releasing later tool gates. No synthetic tool result or final
            // message is sent to the model; state() retains only executed observations.
            throw new EngineStop(delivered);
          }
        }
        return new ToolMessage({
          tool_call_id: id,
          name: call.name,
          content: JSON.stringify(observation.result),
          status: observation.result.status === 'success' ? 'success' : 'error',
        });
      } catch (error) {
        // Stop later gates even if the framework catches a tool error internally.
        stop(error instanceof EngineStop ? error.reason : 'runtime_error');
        throw error;
      } finally {
        gate.release();
      }
    },
  });
  return {
    middleware,
    signal,
    limits,
    state,
    check,
    emit,
    delta(text: string) {
      if (
        acceptingDeltas &&
        !signal.aborted &&
        performance.now() < modelDeadline &&
        performance.now() < taskDeadline &&
        text
      ) {
        emit({ type: 'model_delta', taskId: input.taskId, round, text });
      }
    },
    toolDelta(fragment: ToolCallDelta) {
      if (
        acceptingDeltas &&
        !signal.aborted &&
        performance.now() < modelDeadline &&
        performance.now() < taskDeadline
      ) {
        projector?.delta(fragment);
      }
    },
    close() {
      acceptingDeltas = false;
      for (const current of projectors) {
        current.close();
      }
      clearTimeout(timer);
      controller.abort();
    },
  };
}
