import { createHash } from 'node:crypto';
import type { ChatScope } from '../../../business/learning/index.js';
import type { JsonValue } from '../../../business/shared/contracts.js';
import {
  ChatApiError,
  isActiveStatus,
  type ChatExecutionPointer,
  type ExternalTask,
  type RequestInput,
  type RequestRecord,
} from '../../../application/chat/contracts.js';
import type { TaskStore } from '../../../application/chat/ports.js';
import type { SqliteDatabase } from '../connection/database.js';

function canonical(value: JsonValue): string {
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const object = value as { readonly [key: string]: JsonValue };
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(object[key]!))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function parse<T>(row: Record<string, unknown> | undefined): T | null {
  if (!row) {
    return null;
  }
  return JSON.parse(String(row['data'])) as T;
}

/** Construct only as a guarded participant of chatTransactions.run(). */
export class SqliteTaskStore implements TaskStore {
  constructor(private readonly database: SqliteDatabase) {}

  clearUser(userId: string): void {
    for (const table of ['chat_api_requests', 'chat_api_pointers', 'chat_api_tasks']) {
      this.database.connection.prepare('DELETE FROM ' + table + ' WHERE user_id=?').run(userId);
    }
  }

  getTask(scope: ChatScope, taskId: string): ExternalTask | null {
    const row = this.database.connection
      .prepare('SELECT data FROM chat_api_tasks WHERE user_id=? AND chat_id=? AND task_id=?')
      .get(scope.userId, scope.chatId, taskId);
    return parse<ExternalTask>(row);
  }

  getActiveTask(scope: ChatScope): ExternalTask | null {
    return parse<ExternalTask>(
      this.database.connection
        .prepare(
          "SELECT data FROM chat_api_tasks WHERE user_id=? AND chat_id=? AND status IN ('running','stopping')",
        )
        .get(scope.userId, scope.chatId),
    );
  }

  getSuccessor(scope: ChatScope, taskId: string): ExternalTask | null {
    return parse<ExternalTask>(
      this.database.connection
        .prepare(
          'SELECT data FROM chat_api_tasks WHERE user_id=? AND chat_id=? AND parent_task_id=?',
        )
        .get(scope.userId, scope.chatId, taskId),
    );
  }

  insertTask(task: ExternalTask): void {
    if (
      task.revision !== 1 ||
      !task.taskId.trim() ||
      !task.requestId.trim() ||
      !['send', 'retry'].includes(task.kind)
    ) {
      throw new ChatApiError(400, 'invalid_input', '任务初始标识或版本无效。');
    }
    if ((task.kind === 'retry') !== (task.parentTaskId !== null)) {
      throw new ChatApiError(400, 'invalid_input', '重试任务必须关联原任务。');
    }
    const message = this.database.connection
      .prepare(
        "SELECT id FROM chat_messages WHERE user_id=? AND chat_id=? AND id=? AND json_extract(data,'$.role')='user'",
      )
      .get(task.userId, task.chatId, task.userMessageId);
    if (!message) {
      throw new ChatApiError(404, 'not_found', '原用户消息不存在。');
    }
    if (task.canRetry && task.status !== 'failed' && task.status !== 'cancelled') {
      throw new ChatApiError(400, 'invalid_input', '当前任务状态不可重试。');
    }
    this.database.connection
      .prepare('INSERT INTO chat_api_tasks(user_id,chat_id,data) VALUES(?,?,?)')
      .run(task.userId, task.chatId, JSON.stringify(task));
  }

  updateTask(task: ExternalTask, expectedRevision: number): ExternalTask {
    const previous = this.getTask(task, task.taskId);
    if (!previous || previous.revision !== expectedRevision) {
      throw new ChatApiError(409, 'conflict', '任务版本已变化。');
    }
    for (const field of [
      'requestId',
      'userMessageId',
      'parentTaskId',
      'kind',
      'createdAt',
    ] as const) {
      if (task[field] !== previous[field]) {
        throw new ChatApiError(409, 'conflict', '不能改写任务的初始归属。');
      }
    }
    if (
      (!isActiveStatus(previous.status) && task.status !== previous.status) ||
      (previous.status === 'stopping' && task.status === 'running')
    ) {
      throw new ChatApiError(409, 'conflict', '不能逆转任务状态。');
    }
    if (task.canRetry && task.status !== 'failed' && task.status !== 'cancelled') {
      throw new ChatApiError(400, 'invalid_input', '当前任务状态不可重试。');
    }
    const candidate = { ...task, revision: expectedRevision, updatedAt: previous.updatedAt };
    if (
      canonical(candidate as unknown as JsonValue) === canonical(previous as unknown as JsonValue)
    ) {
      return previous;
    }
    const visibleFields = [
      'status',
      'outcome',
      'runtimeReason',
      'reason',
      'error',
      'canRetry',
      'artifactMessageIds',
    ] as const;
    const visibleChanged = visibleFields.some(
      (field) =>
        canonical(task[field] as unknown as JsonValue) !==
        canonical(previous[field] as unknown as JsonValue),
    );
    const nextRevision = expectedRevision + (visibleChanged ? 1 : 0);
    if (!Number.isSafeInteger(nextRevision)) {
      throw new ChatApiError(409, 'conflict', '任务版本已达到上限。');
    }
    const next = { ...task, revision: nextRevision };
    const result = this.database.connection
      .prepare(
        'UPDATE chat_api_tasks SET data=? WHERE user_id=? AND chat_id=? AND task_id=? AND revision=?',
      )
      .run(JSON.stringify(next), task.userId, task.chatId, task.taskId, expectedRevision);
    if (result.changes !== 1) {
      throw new ChatApiError(409, 'conflict', '任务版本已变化。');
    }
    return next;
  }

  getRequest(scope: ChatScope, requestId: string): RequestRecord | null {
    return parse<RequestRecord>(
      this.database.connection
        .prepare(
          'SELECT data FROM chat_api_requests WHERE user_id=? AND chat_id=? AND request_id=?',
        )
        .get(scope.userId, scope.chatId, requestId),
    );
  }

  recordRequest(input: RequestInput): RequestRecord {
    const identity = canonical({
      kind: input.kind,
      method: input.method,
      path: input.path,
      body: input.body,
    });
    const fingerprint = createHash('sha256').update(identity).digest('hex');
    const previous = this.getRequest(input, input.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.taskId !== input.taskId) {
        throw new ChatApiError(409, 'request_conflict', '请求标识已用于不同操作。');
      }
      return previous;
    }
    const task = this.getTask(input, input.taskId);
    if (
      !task ||
      (input.kind !== 'stop' && (task.requestId !== input.requestId || task.kind !== input.kind))
    ) {
      throw new ChatApiError(409, 'request_conflict', '请求与任务关联不一致。');
    }
    const record = { ...input, fingerprint };
    this.database.connection
      .prepare(
        'INSERT INTO chat_api_requests(user_id,chat_id,request_id,task_id,fingerprint,data) VALUES(?,?,?,?,?,?)',
      )
      .run(
        input.userId,
        input.chatId,
        input.requestId,
        input.taskId,
        fingerprint,
        JSON.stringify(record),
      );
    return record;
  }

  getPointer(scope: ChatScope): ChatExecutionPointer {
    const row = this.database.connection
      .prepare(
        'SELECT latest_task_id, current_session_id FROM chat_api_pointers WHERE user_id=? AND chat_id=?',
      )
      .get(scope.userId, scope.chatId);
    return {
      latestTaskId: (row?.['latest_task_id'] as string | null) ?? null,
      currentSessionId: (row?.['current_session_id'] as string | null) ?? null,
    };
  }

  setPointer(scope: ChatScope, pointer: ChatExecutionPointer): void {
    this.database.connection
      .prepare(
        'INSERT INTO chat_api_pointers(user_id,chat_id,latest_task_id,current_session_id) VALUES(?,?,?,?) ON CONFLICT(user_id,chat_id) DO UPDATE SET latest_task_id=excluded.latest_task_id,current_session_id=excluded.current_session_id',
      )
      .run(scope.userId, scope.chatId, pointer.latestTaskId, pointer.currentSessionId);
  }
}
