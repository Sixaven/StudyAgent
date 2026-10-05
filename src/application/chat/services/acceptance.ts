import type { ChatWriteGate } from './write-gate.js';
import { randomUUID } from 'node:crypto';
import { ChatApiError, type ExternalTask } from '../contracts.js';
import type { ChatWriteUnit } from '../ports.js';
import type { ChatQueries } from './queries.js';

export function isRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

export function validateSend(value: unknown): {
  requestId: string;
  expectedChatId: string;
  text: string;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ChatApiError(400, 'invalid_input', '需要 requestId 和 text。');
  }
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !['requestId', 'expectedChatId', 'text'].includes(key)) ||
    !isRequestId(input.requestId) ||
    typeof input.expectedChatId !== 'string' ||
    !input.expectedChatId.trim() ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    Array.from(input.text).length > 2000
  ) {
    throw new ChatApiError(
      400,
      'invalid_input',
      'requestId 必须是 UUID，text 必须是 1–2000 码点的非空文字。',
    );
  }
  return { requestId: input.requestId, expectedChatId: input.expectedChatId, text: input.text };
}

export class ChatAcceptance {
  constructor(
    private readonly unit: ChatWriteUnit,
    private readonly queries: ChatQueries,
    private readonly userId: string,
    private readonly dispatch: (task: ExternalTask, text: string, sessionId: string | null) => void,
    private readonly writable: () => boolean,
    private readonly gate?: ChatWriteGate,
  ) {}

  accept(value: unknown) {
    const input = validateSend(value);
    const accepted = this.unit.run((work) => {
      const scope = { userId: this.userId, chatId: work.getOrCreateChat(this.userId).id };
      if (scope.chatId !== input.expectedChatId) {
        throw new ChatApiError(409, 'stale_chat', '聊天身份已过期，请刷新当前聊天。');
      }
      this.gate?.assertWritable();
      const previous = work.tasks.getRequest(scope, input.requestId);
      const request = {
        ...scope,
        requestId: input.requestId,
        kind: 'send' as const,
        method: 'POST' as const,
        path: '/api/v1/chat/messages',
        body: { expectedChatId: input.expectedChatId, text: input.text },
        createdAt: new Date().toISOString(),
      };
      if (previous) {
        work.tasks.recordRequest({ ...request, taskId: previous.taskId });
        return { replay: true, taskId: previous.taskId };
      }
      if (!this.writable()) {
        throw new ChatApiError(503, 'unavailable', '服务尚未开放写入或正在关闭。');
      }
      const active = work.tasks.getActiveTask(scope);
      if (active) {
        throw new ChatApiError(409, 'busy', '当前聊天正在处理消息。', {
          existingTaskId: active.taskId,
        });
      }
      const taskId = randomUUID();
      const message = work.appendUser({
        ...scope,
        operationId: input.requestId + ':accept',
        requestId: input.requestId,
        taskId,
        content: input.text,
      });
      const task: ExternalTask = {
        ...scope,
        taskId,
        requestId: input.requestId,
        kind: 'send',
        userMessageId: message.id,
        parentTaskId: null,
        runtimeTaskId: null,
        action: null,
        revision: 1,
        status: 'running',
        outcome: null,
        runtimeReason: null,
        reason: null,
        error: null,
        canRetry: false,
        artifactMessageIds: [message.id],
        createdAt: request.createdAt,
        updatedAt: request.createdAt,
      };
      work.tasks.insertTask(task);
      work.tasks.recordRequest({ ...request, taskId });
      const pointer = work.tasks.getPointer(scope);
      const latest = pointer.latestTaskId ? work.tasks.getTask(scope, pointer.latestTaskId) : null;
      if (latest?.canRetry) {
        work.tasks.updateTask(
          { ...latest, canRetry: false, updatedAt: request.createdAt },
          latest.revision,
        );
      }
      work.tasks.setPointer(scope, { ...pointer, latestTaskId: taskId });
      return { replay: false, taskId, task, sessionId: pointer.currentSessionId };
    });
    // Dispatch must not throw back into an already committed HTTP acceptance.
    if (accepted.task) {
      this.dispatch(accepted.task, input.text, accepted.sessionId ?? null);
    }
    const view = this.queries.task(accepted.taskId);
    const userMessage = view.savedMessages.find(
      (message) => message.id === view.task.userMessageId,
    );
    if (!userMessage) {
      throw new ChatApiError(503, 'unavailable', '已接受请求的消息暂不可读，请按 requestId 查询。');
    }
    return { replay: accepted.replay, userMessage, view };
  }
}
