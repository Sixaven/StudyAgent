import type { ChatQueries } from '../../chat/services/queries.js';
import type { DebugTraceStore } from '../ports/trace-store.js';
import type { DebugTaskRead, DebugEventPage } from '../contracts/trace.js';
import type { ExternalTask } from '../../chat/contracts.js';
import type { DebugTaskSummary } from '../contracts/trace.js';
function debugTaskDto(task: ExternalTask): DebugTaskSummary {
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
import { DebugError } from '../contracts/reset.js';
export class DebugTraceService {
  constructor(
    private readonly queries: ChatQueries,
    private readonly store: DebugTraceStore,
    private readonly userId: string,
    private readonly serverInstanceId: string,
    private readonly maxPageBytes: number,
    private readonly recording = true,
  ) {}
  task(taskId?: string): DebugTaskRead {
    const latest = this.queries.chat();
    const task = taskId ? this.queries.task(taskId).task : (latest.latestTask?.task ?? null);
    const cache = task
      ? this.store.read({ userId: this.userId, chatId: latest.chatId, taskId: task.taskId })
      : null;
    let traceUnavailableReason: DebugTaskRead['traceUnavailableReason'] = 'no_task';
    if (task && !this.recording) {
      traceUnavailableReason = 'not_recorded';
    } else if (cache) {
      // A null reason is valid when the trace is available.
      traceUnavailableReason = cache.traceUnavailableReason;
    }
    return {
      chatId: latest.chatId,
      task: task ? debugTaskDto(task) : null,
      serverInstanceId: this.serverInstanceId,
      checkedAt: new Date().toISOString(),
      traceAvailability: cache?.traceAvailability ?? 'unavailable',
      traceUnavailableReason,
      firstAvailableEventId: cache?.firstAvailableEventId ?? null,
      droppedEventCount: cache?.droppedEventCount ?? 0,
      truncated: cache?.truncated ?? false,
      modelCalls: cache?.calls.map((c) => c.call) ?? [],
      modelCallsTruncated: cache?.modelCallsTruncated ?? false,
    };
  }
  events(taskId: string, after: number, limit: number): DebugEventPage {
    const task = this.task(taskId);
    const cache = this.store.read({ userId: this.userId, chatId: task.chatId, taskId });
    const { task: ignored, modelCalls, modelCallsTruncated, ...info } = task;
    const page: DebugEventPage = { ...info, taskId, events: [], nextAfter: after, hasMore: false };
    const pending = cache.events.filter((e) => e.eventId > after);
    for (const event of pending.slice(0, limit)) {
      const candidate = {
        ...page,
        events: [...page.events, event],
        nextAfter: event.eventId,
        hasMore: true,
      };
      if (Buffer.byteLength(JSON.stringify({ data: candidate }), 'utf8') > this.maxPageBytes) {
        break;
      }
      page.events.push(event);
      page.nextAfter = event.eventId;
    }
    page.hasMore = pending.length > page.events.length;
    return page;
  }
  modelCall(taskId: string, callId: string) {
    const task = this.task(taskId);
    const call = this.store
      .read({ userId: this.userId, chatId: task.chatId, taskId })
      .calls.find((c) => c.call.callId === callId);
    if (!call) {
      throw new DebugError(404, 'trace_unavailable', '本次调用记录已不可用。');
    }
    return { ...call, checkedAt: new Date().toISOString() };
  }
}
