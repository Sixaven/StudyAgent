import {
  freezeData,
  type ContextBuilder,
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

export interface RuntimeDependencies {
  readonly model: Model;
  readonly tools: ToolRegistry;
  readonly buildContext: ContextBuilder;
  readonly events?: EventSink;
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
  const trustedInput = freezeData(structuredClone(input));
  const messages: TaskMessage[] = [{ role: 'user', text: input.text }];
  const seenCalls = new Set<string>();
  const descriptions = dependencies.tools.descriptions(trustedInput.scope);
  let round = 0;
  let terminationReason: TerminationReason | null = null;

  function state(): RuntimeTaskState {
    return freezeData(structuredClone({ input: trustedInput, round, messages, terminationReason }));
  }
  function emit(event: Parameters<EventSink>[0]): void {
    try {
      dependencies.events?.(freezeData(structuredClone(event)));
    } catch {
      // Observability must not cause a business operation to run again.
    }
  }
  function finish(reason: TerminationReason, text: string | null = null): TaskResult {
    terminationReason = reason;
    emit({ type: 'task_finished', taskId: trustedInput.taskId, reason });
    return freezeData({ taskId: trustedInput.taskId, reason, text, state: state() });
  }

  emit({ type: 'task_started', taskId: trustedInput.taskId });
  try {
    // M1 keeps a basic bound; deadline, total calls and repetition policy arrive in M2.
    for (round = 1; round <= 8; round += 1) {
      if (signal.aborted) {
        return finish('cancelled');
      }
      const context = dependencies.buildContext(state(), descriptions);
      // Tool policy belongs exclusively to the registry, not the context builder.
      const modelInput = freezeData({
        system: context.system,
        messages: structuredClone(context.messages),
        tools: descriptions,
      });
      let action: ModelAction;
      try {
        action = await dependencies.model(modelInput, signal);
      } catch {
        return finish(signal.aborted ? 'cancelled' : 'model_error');
      }
      if (signal.aborted) {
        return finish('cancelled');
      }
      if (!validAction(action, seenCalls)) {
        return finish('model_protocol_error');
      }
      action = freezeData(structuredClone(action));
      messages.push({ role: 'assistant', action });
      if (action.kind === 'final') {
        return finish('completed', action.text);
      }

      for (const call of action.calls) {
        if (signal.aborted) {
          return finish('cancelled');
        }
        seenCalls.add(call.callId);
        const observation = await dependencies.tools.execute(call, {
          scope: trustedInput.scope,
          round,
          // M1 demo scope only. Learning writes supply business identity in M3.
          operationId: trustedInput.scope.requestId + ':demo:' + call.callId,
          signal,
        });
        messages.push({ role: 'tool', observation });
        emit({ type: 'tool_finished', taskId: trustedInput.taskId, observation });
      }
    }
    round = 8;
    return finish('round_limit');
  } catch {
    return finish('runtime_error');
  }
}
