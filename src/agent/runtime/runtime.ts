import { observeExecution } from '../observability/scope.js';
import {
  freezeData,
  ModelProtocolError,
  type ContextBuilder,
  type ContextSnapshot,
  type BusinessFacts,
  type ToolExecutionObservation,
  type EventSink,
  type Model,
  type ModelAction,
  type RuntimeTaskState,
  type TaskInput,
  type TaskMessage,
  type TaskResult,
  type TerminationReason,
} from '../contracts.js';
import type { ToolRegistry } from '../tools/tools.js';

import { ContextOverflow } from './context.js';
import { withModelCall, modelContextOverflow } from '../context/diagnostics.js';
import type { ContextOptions } from '../context/budget.js';
import { resolveLimits, repetitionKey, waitForModel, type RuntimeLimits } from './limits.js';
import type { ReplyStreamingOptions } from '../streaming/contracts.js';
import { createReplyProjector } from '../streaming/reply-projector.js';

export interface RuntimeDependencies {
  readonly reply?: ReplyStreamingOptions;
  readonly modelBudget?: ContextOptions;
  readonly onContext?: (context: ContextSnapshot) => void;
  readonly finalReason?: (state: RuntimeTaskState) => TerminationReason;
  // Called only after a successful tool and snapshot refresh, before another tool/model.
  readonly afterToolReason?: (state: RuntimeTaskState) => TerminationReason | null;
  readonly model: Model;
  readonly tools: ToolRegistry;
  readonly buildContext: ContextBuilder;
  readonly events?: EventSink;
  readonly limits?: Partial<RuntimeLimits>;
  readonly refreshFacts?: (
    observation: ToolExecutionObservation,
    state: RuntimeTaskState,
  ) => BusinessFacts;
}
function validAction(value: unknown, seenCalls: ReadonlySet<string>): value is ModelAction {
  if (value === null || typeof value !== 'object' || !('kind' in value)) {
    return false;
  }
  if (value.kind === 'final') {
    return 'text' in value && typeof value.text === 'string' && value.text.trim().length > 0;
  }
  if (
    value.kind !== 'tools' ||
    !('calls' in value) ||
    !Array.isArray(value.calls) ||
    value.calls.length === 0
  ) {
    return false;
  }
  const batchIds = new Set<string>();
  for (const call of value.calls) {
    if (
      !call ||
      typeof call.callId !== 'string' ||
      !call.callId.trim() ||
      typeof call.name !== 'string' ||
      !call.name.trim() ||
      !Object.hasOwn(call, 'arguments') ||
      seenCalls.has(call.callId) ||
      batchIds.has(call.callId)
    ) {
      return false;
    }
    batchIds.add(call.callId);
  }
  return true;
}

export async function runTask(
  input: TaskInput,
  dependencies: RuntimeDependencies,
  signal: AbortSignal = new AbortController().signal,
): Promise<TaskResult> {
  const limits = resolveLimits(dependencies.limits);
  const trustedInput = freezeData(structuredClone(input));
  const messages: TaskMessage[] = [{ role: 'user', text: input.text }];
  const seenCalls = new Set<string>();
  const savedStepIds = new Set<string>();
  const repetitions = new Map<string, number>();
  const projectors: ReturnType<typeof createReplyProjector>[] = [];
  const descriptions = dependencies.tools.descriptions(trustedInput.scope);
  const deadline = performance.now() + limits.taskTimeoutMs;
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => deadlineController.abort(), limits.taskTimeoutMs);
  const taskSignal = AbortSignal.any([signal, deadlineController.signal]);
  let facts = trustedInput.facts;
  let round = 0;
  let toolCalls = 0;
  let terminationReason: TerminationReason | null = null;

  function state(): RuntimeTaskState {
    return freezeData(
      structuredClone({
        input: trustedInput,
        round,
        messages,
        terminationReason,
        ...(facts ? { facts } : {}),
      }),
    );
  }
  function emit(event: Parameters<EventSink>[0]): void {
    observeExecution({ kind: 'agent', event });
    try {
      dependencies.events?.(freezeData(structuredClone(event)));
    } catch {
      // Observability must not cause a business operation to run again.
    }
  }
  function stopReason(): TerminationReason | null {
    if (signal.aborted) {
      return 'cancelled';
    }
    if (deadlineController.signal.aborted || performance.now() >= deadline) {
      return 'deadline';
    }
    return null;
  }
  function finish(reason: TerminationReason, text: string | null = null): TaskResult {
    terminationReason = reason;
    emit({ type: 'task_finished', taskId: trustedInput.taskId, reason });
    return freezeData({ taskId: trustedInput.taskId, reason, text, state: state() });
  }

  emit({ type: 'task_started', taskId: trustedInput.taskId });
  try {
    while (round < limits.maxRounds) {
      const stopped = stopReason();
      if (stopped) {
        return finish(stopped);
      }
      round += 1;
      const context = dependencies.buildContext(state(), descriptions);
      const modelInput = freezeData({ ...structuredClone(context), tools: descriptions });
      if (context.budget) {
        emit({ type: 'context_built', taskId: input.taskId, round, budget: context.budget });
      }
      const beforeModel = stopReason();
      if (beforeModel) {
        return finish(beforeModel);
      }
      dependencies.onContext?.(modelInput);
      const projector = dependencies.reply
        ? createReplyProjector({
            ...dependencies.reply,
            runtimeTaskId: trustedInput.taskId,
            round,
            allowedTools: descriptions.map((tool) => tool.name),
          })
        : undefined;
      if (projector) {
        projectors.push(projector);
      }
      const modelController = new AbortController();
      const modelSignal = AbortSignal.any([taskSignal, modelController.signal]);
      const modelTimer = setTimeout(() => modelController.abort(), limits.modelTimeoutMs);
      const modelDeadline = performance.now() + limits.modelTimeoutMs;
      let acceptingDeltas = true;
      let action: ModelAction;
      try {
        action = await waitForModel(
          withModelCall(
            {
              context: modelInput,
              round,
              signal: modelSignal,
              budget: dependencies.modelBudget,
              diagnostic: (diagnostic) => {
                emit({ type: 'model_request', taskId: input.taskId, round, diagnostic });
              },
            },
            () =>
              dependencies.model(
                modelInput,
                modelSignal,
                (text) => {
                  if (
                    acceptingDeltas &&
                    !modelSignal.aborted &&
                    !stopReason() &&
                    performance.now() < modelDeadline
                  ) {
                    emit({ type: 'model_delta', taskId: input.taskId, round, text });
                  }
                },
                (fragment) => {
                  if (
                    acceptingDeltas &&
                    !modelSignal.aborted &&
                    !stopReason() &&
                    performance.now() < modelDeadline
                  ) {
                    projector?.delta(fragment);
                  }
                },
              ),
          ),
          modelSignal,
        );
      } catch (error) {
        const reason = stopReason();
        if (reason) {
          return finish(reason);
        }
        if (modelController.signal.aborted || performance.now() >= modelDeadline) {
          return finish('model_timeout');
        }
        if (modelContextOverflow(error)) {
          return finish('context_overflow');
        }
        return finish(error instanceof ModelProtocolError ? 'model_protocol_error' : 'model_error');
      } finally {
        acceptingDeltas = false;
        clearTimeout(modelTimer);
      }
      const afterModel = stopReason();
      if (afterModel) {
        return finish(afterModel);
      }
      if (performance.now() >= modelDeadline) {
        return finish('model_timeout');
      }
      if (!validAction(action, seenCalls)) {
        return finish('model_protocol_error');
      }
      action = freezeData(structuredClone(action));
      projector?.complete(action);
      messages.push({ role: 'assistant', action });
      if (action.kind === 'final') {
        return finish(dependencies.finalReason?.(state()) ?? 'completed', action.text);
      }

      for (const [toolIndex, call] of action.calls.entries()) {
        const beforeTool = stopReason();
        if (beforeTool) {
          return finish(beforeTool);
        }
        if (toolCalls >= limits.maxToolCalls) {
          return finish('tool_limit');
        }
        const key = repetitionKey(call, trustedInput.scope, facts?.stateVersion ?? 0);
        const previousCalls = repetitions.get(key) ?? 0;
        if (previousCalls >= limits.maxRepeatedCalls) {
          return finish('repeated_call');
        }
        repetitions.set(key, previousCalls + 1);
        toolCalls += 1;
        seenCalls.add(call.callId);
        emit({
          type: 'tool_started',
          taskId: input.taskId,
          round,
          callId: call.callId,
          toolName: call.name,
        });
        const observation = await dependencies.tools.execute(call, {
          scope: trustedInput.scope,
          round,
          runtimeTaskId: trustedInput.taskId,
          toolIndex,
          // Demonstration only; learning writes introduce business operation identity in M3.
          operationId: trustedInput.scope.requestId + ':demo:' + call.callId,
          signal: taskSignal,
          timeoutMs: limits.toolTimeoutMs,
        });
        messages.push({ role: 'tool', observation });
        projector?.toolResult(call.callId, observation.result.status === 'success');
        emit({ type: 'tool_finished', taskId: trustedInput.taskId, observation });
        if (call.name === 'save_step' && observation.result.status === 'success') {
          const data = observation.result.data;
          if (
            data &&
            typeof data === 'object' &&
            !Array.isArray(data) &&
            'id' in data &&
            typeof data.id === 'string' &&
            !savedStepIds.has(data.id)
          ) {
            savedStepIds.add(data.id);
            emit({ type: 'step_saved', taskId: trustedInput.taskId, stepId: data.id });
          }
        }
        if (
          observation.result.status === 'success' &&
          descriptions.find((tool) => tool.name === call.name)?.kind === 'write' &&
          dependencies.refreshFacts
        ) {
          const updated = dependencies.refreshFacts(observation, state());
          if (
            updated.scope.userId !== trustedInput.scope.userId ||
            updated.scope.sessionId !== trustedInput.scope.sessionId ||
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
        const afterTool = stopReason();
        if (afterTool) {
          return finish(afterTool);
        }
        if (observation.result.status === 'success') {
          const delivered = dependencies.afterToolReason?.(state());
          if (delivered) {
            return finish(stopReason() ?? delivered);
          }
        }
      }
      projector?.close();
    }
    return finish('round_limit');
  } catch (error) {
    if (error instanceof ContextOverflow) {
      if (error.budget) {
        emit({ type: 'context_overflow', taskId: input.taskId, round, budget: error.budget });
      }
      return finish('context_overflow');
    }
    return finish('runtime_error');
  } finally {
    for (const projector of projectors) {
      projector.close();
    }
    clearTimeout(deadlineTimer);
  }
}
