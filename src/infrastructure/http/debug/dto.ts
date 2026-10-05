import type { DebugTaskSummary } from '../../../application/debug/contracts/trace.js';
import type { ExternalTask } from '../../../application/chat/contracts.js';

export function debugTaskDto(task: ExternalTask): DebugTaskSummary {
  const {
    chatId,
    taskId,
    requestId,
    parentTaskId,
    runtimeTaskId,
    revision,
    status,
    outcome,
    reason,
    runtimeReason,
    error,
    canRetry,
    createdAt,
    updatedAt,
  } = task;
  return {
    chatId,
    taskId,
    requestId,
    parentTaskId,
    runtimeTaskId,
    revision,
    status,
    outcome,
    reason,
    runtimeReason,
    error,
    canRetry,
    createdAt,
    updatedAt,
  };
}
