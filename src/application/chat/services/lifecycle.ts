import type { ChatWriteGate } from './write-gate.js';
import { randomUUID } from 'node:crypto';
import { ChatApiError, isActiveStatus, type ExternalTask } from '../contracts.js';
import type { ChatWriteUnit } from '../ports.js';
import type { ChatQueries } from './queries.js';
import type { ChatExecution } from './execution.js';
import { isRequestId } from './acceptance.js';

export interface ChatRecovery {
  canResume(task: ExternalTask): boolean;
  interrupt(task: ExternalTask): void;
}

function controlInput(value: unknown): { requestId: string; expectedChatId: string } {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !['requestId', 'expectedChatId'].includes(key))
  ) {
    throw new ChatApiError(400, 'invalid_input', '只接受 requestId。');
  }
  const input = value as Record<string, unknown>;
  if (
    !isRequestId(input.requestId) ||
    typeof input.expectedChatId !== 'string' ||
    !input.expectedChatId.trim()
  ) {
    throw new ChatApiError(400, 'invalid_input', 'requestId 必须是 UUID。');
  }
  return { requestId: input.requestId, expectedChatId: input.expectedChatId };
}

export class ChatLifecycle {
  constructor(
    private readonly unit: ChatWriteUnit,
    private readonly queries: ChatQueries,
    private readonly userId: string,
    private readonly recovery: ChatRecovery,
    private readonly execution: ChatExecution | null,
    private readonly gate?: ChatWriteGate,
  ) {}

  reconcile(): string | null {
    const pending = this.queries.chat().activeTask?.task;
    if (!pending) {
      return null;
    }
    // No model or write replay. Interruption is idempotent and precedes releasing the slot.
    this.recovery.interrupt(pending);
    const safe = this.recovery.canResume(pending);
    this.unit.run((work) => {
      const task = work.tasks.getTask(pending, pending.taskId)!;
      work.tasks.updateTask(
        {
          ...task,
          status: 'failed',
          reason: 'server_restarted',
          error: { code: 'server_restarted', message: '服务已重启，已保存的成果仍可查看。' },
          artifactMessageIds: work.getArtifacts(task, task.taskId).messages.map((m) => m.id),
          canRetry:
            safe &&
            work.tasks.getPointer(task).latestTaskId === task.taskId &&
            !work.tasks.getSuccessor(task, task.taskId),
          updatedAt: new Date().toISOString(),
        },
        task.revision,
      );
    });
    return pending.taskId;
  }

  stop(taskId: string, value: unknown) {
    const input = controlInput(value);
    const id = input.requestId;
    const task = this.unit.run((work) => {
      const scope = { userId: this.userId, chatId: work.getOrCreateChat(this.userId).id };
      if (scope.chatId !== input.expectedChatId) {
        throw new ChatApiError(409, 'stale_chat', '聊天身份已过期，请刷新当前聊天。');
      }
      this.gate?.assertWritable();
      const previous = work.tasks.getRequest(scope, id);
      const request = {
        ...scope,
        requestId: id,
        taskId,
        kind: 'stop' as const,
        method: 'POST' as const,
        path: `/api/v1/tasks/${taskId}/stop`,
        body: { expectedChatId: input.expectedChatId },
        createdAt: new Date().toISOString(),
      };
      if (previous) {
        work.tasks.recordRequest(request);
        return work.tasks.getTask(scope, taskId)!;
      }
      if (!this.execution?.writable) {
        throw new ChatApiError(503, 'unavailable', '服务正在关闭。');
      }
      const current = work.tasks.getTask(scope, taskId);
      if (!current) {
        throw new ChatApiError(404, 'not_found', '任务不存在。');
      }
      work.tasks.recordRequest(request);
      if (isActiveStatus(current.status)) {
        return work.tasks.updateTask(
          { ...current, status: 'stopping', updatedAt: request.createdAt },
          current.revision,
        );
      }
      return current;
    });
    if (isActiveStatus(task.status)) {
      this.execution?.stop(taskId);
    }
    const view = this.queries.task(taskId);
    return { statusCode: isActiveStatus(view.task.status) ? 202 : 200, view };
  }

  retry(taskId: string, value: unknown) {
    const input = controlInput(value);
    const id = input.requestId;
    const candidate = this.unit.run((work) => {
      const scope = { userId: this.userId, chatId: work.getOrCreateChat(this.userId).id };
      if (scope.chatId !== input.expectedChatId) {
        throw new ChatApiError(409, 'stale_chat', '聊天身份已过期，请刷新当前聊天。');
      }
      this.gate?.assertWritable();
      if (work.tasks.getRequest(scope, id)) {
        return null;
      }
      return work.tasks.getTask(scope, taskId);
    });
    const safe = !!candidate?.canRetry && this.recovery.canResume(candidate);
    if (candidate?.canRetry && !safe) {
      this.unit.run((work) =>
        work.tasks.updateTask(
          { ...candidate, canRetry: false, updatedAt: new Date().toISOString() },
          candidate.revision,
        ),
      );
    }
    // Synchronous reads and the acceptance transaction cannot interleave with another request.
    const accepted = this.unit.run((work) => {
      const scope = { userId: this.userId, chatId: work.getOrCreateChat(this.userId).id };
      if (scope.chatId !== input.expectedChatId) {
        throw new ChatApiError(409, 'stale_chat', '聊天身份已过期，请刷新当前聊天。');
      }
      this.gate?.assertWritable();
      const previous = work.tasks.getRequest(scope, id);
      const request = {
        ...scope,
        requestId: id,
        kind: 'retry' as const,
        method: 'POST' as const,
        path: `/api/v1/tasks/${taskId}/retry`,
        body: { expectedChatId: input.expectedChatId },
        createdAt: new Date().toISOString(),
      };
      if (previous) {
        work.tasks.recordRequest({ ...request, taskId: previous.taskId });
        return { replay: true, taskId: previous.taskId };
      }
      if (!this.execution?.writable) {
        throw new ChatApiError(503, 'unavailable', '服务正在关闭。');
      }
      const parent = work.tasks.getTask(scope, taskId);
      if (!parent) {
        throw new ChatApiError(404, 'not_found', '任务不存在。');
      }
      const successor = work.tasks.getSuccessor(scope, taskId);
      if (successor) {
        throw new ChatApiError(409, 'retry_not_allowed', '原任务已有重试后继。', {
          existingTaskId: successor.taskId,
        });
      }
      const pointer = work.tasks.getPointer(scope);
      if (
        !safe ||
        !parent.canRetry ||
        !['failed', 'cancelled'].includes(parent.status) ||
        pointer.latestTaskId !== taskId ||
        work.tasks.getActiveTask(scope)
      ) {
        throw new ChatApiError(409, 'retry_not_allowed', '当前任务不可重试。');
      }
      const messages = work.getArtifacts(scope, taskId).messages;
      const user = messages.find((m) => m.id === parent.userMessageId);
      if (!user) {
        throw new ChatApiError(503, 'unavailable', '原始消息不可读。');
      }
      const child: ExternalTask = {
        ...parent,
        taskId: randomUUID(),
        requestId: id,
        kind: 'retry',
        parentTaskId: taskId,
        runtimeTaskId: null,
        revision: 1,
        status: 'running',
        outcome: null,
        runtimeReason: null,
        reason: null,
        error: null,
        canRetry: false,
        artifactMessageIds: messages.map((m) => m.id),
        createdAt: request.createdAt,
        updatedAt: request.createdAt,
      };
      work.tasks.insertTask(child);
      for (const key of [
        { kind: 'task' as const, id: child.taskId },
        { kind: 'request' as const, id },
      ]) {
        work.linkArtifacts({
          ...scope,
          operationId: id + ':inherit:' + key.kind,
          key,
          messageIds: child.artifactMessageIds!,
        });
      }
      work.tasks.recordRequest({ ...request, taskId: child.taskId });
      work.tasks.updateTask(
        { ...parent, canRetry: false, updatedAt: request.createdAt },
        parent.revision,
      );
      work.tasks.setPointer(scope, { ...pointer, latestTaskId: child.taskId });
      return {
        replay: false,
        taskId: child.taskId,
        child,
        text: user.content,
        sessionId: parent.action?.sessionId ?? pointer.currentSessionId,
      };
    });
    if (accepted.child) {
      this.execution!.dispatch(accepted.child, accepted.text, accepted.sessionId);
    }
    return { statusCode: accepted.replay ? 200 : 202, view: this.queries.task(accepted.taskId) };
  }
}
