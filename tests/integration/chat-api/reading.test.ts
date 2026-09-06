import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { createChatReadUnit, openChatApi } from '../../../src/bootstrap/chat/api.js';
import { SqliteTaskStore } from '../../../src/infrastructure/sqlite/chat-api/task-store.js';
import { ChatApiError, type ExternalTask } from '../../../src/application/chat/contracts.js';
import {
  messageDto,
  type ChatMessageDto,
  type TaskSnapshot,
} from '../../../src/infrastructure/http/chat/dto.js';
import type { ChatMessage } from '../../../src/business/learning/index.js';

interface ReadEnvelope {
  data: TaskSnapshot & {
    messages: ChatMessageDto[];
    activeTask: TaskSnapshot;
    latestTask: TaskSnapshot;
    olderCursor: string | null;
    task: TaskSnapshot;
    runtimeTaskId?: string;
  };
  error: { code: string };
}
async function read(response: Response): Promise<ReadEnvelope> {
  return (await response.json()) as ReadEnvelope;
}
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'study-chat-api-'));
  const config = loadConfig({
    STUDY_DATABASE_PATH: join(directory, 'test.sqlite'),
    STUDY_RAW_FILES_PATH: join(directory, 'raw'),
  });
  const business = { config, sources: [] };
  const system = openBusinessSystem(business);
  const chat = system.learning.chat.getOrCreate('alice');
  const scope = { userId: 'alice', chatId: chat.id };
  const unit = createChatReadUnit(system);
  return { directory, business, system, scope, unit };
}

function seed(f: ReturnType<typeof fixture>, status: ExternalTask['status'] = 'failed') {
  return f.system.learning.chatTransactions.run(
    (database) => new SqliteTaskStore(database),
    (work, tasks) => {
      const message = f.system.learning.chatTransactions.appendUser(work, {
        ...f.scope,
        operationId: 'send-1',
        content: '学习 Agent',
        requestId: 'request-1',
        taskId: 'task-1',
      });
      const task: ExternalTask = {
        ...f.scope,
        taskId: 'task-1',
        requestId: 'request-1',
        kind: 'send',
        userMessageId: message.id,
        parentTaskId: null,
        runtimeTaskId: null,
        action: null,
        revision: 1,
        status,
        outcome: null,
        runtimeReason: null,
        reason: null,
        error: null,
        canRetry: status === 'failed',
        createdAt: '2026-09-06T00:00:00.000Z',
        updatedAt: '2026-09-06T00:00:00.000Z',
      };
      tasks.insertTask(task);
      tasks.recordRequest({
        ...f.scope,
        requestId: task.requestId,
        kind: 'send',
        method: 'POST',
        path: '/api/v1/chat/messages',
        body: { text: message.content },
        taskId: task.taskId,
        createdAt: task.createdAt,
      });
      tasks.setPointer(f.scope, { latestTaskId: task.taskId, currentSessionId: null });
      return task;
    },
  );
}

test('HTTP reads empty state, rejects unknown requests, invalid parameters and writes', async () => {
  const f = fixture();
  await f.system.close();
  const api = await openChatApi({ userId: 'alice', port: 0, business: f.business });
  try {
    assert.ok(api.address && typeof api.address === 'object');
    const base = `http://127.0.0.1:${api.address.port}/api/v1`;
    const result = await read(await fetch(`${base}/chat`));
    assert.deepEqual(result.data.messages, []);
    assert.equal(result.data.activeTask, null);
    assert.equal(result.data.latestTask, null);
    for (const path of ['/chat/requests/missing', '/tasks/missing', '/unknown']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 404);
      assert.equal((await read(response)).error.code, 'not_found');
    }
    for (const query of ['limit=0', 'limit=101', 'limit=1&limit=2', 'before=!!!', 'userId=bob']) {
      assert.equal((await fetch(`${base}/chat/messages?${query}`)).status, 400);
    }
    assert.equal((await fetch(`${base}/chat/messages`, { method: 'POST' })).status, 405);
    assert.equal(api.pendingTaskId, null);
  } finally {
    await api.close();
    rmSync(f.directory, { recursive: true });
  }
});

test('HTTP reads persisted original-task artifacts, stable pagination and scoped requests after reopen', async () => {
  const f = fixture();
  seed(f, 'running');
  f.system.learning.chat.appendAssistant({
    ...f.scope,
    operationId: 'partial',
    content: '已保存的部分成果',
    references: [],
    requestId: 'request-1',
    taskId: 'task-1',
  });
  for (let index = 0; index < 53; index += 1) {
    f.system.learning.chat.appendUser({
      ...f.scope,
      operationId: `later-${index}`,
      content: `后续消息 ${index}`,
    });
  }
  await f.system.close();
  const api = await openChatApi({ userId: 'alice', port: 0, business: f.business });
  const other = await openChatApi({ userId: 'bob', port: 0, business: f.business });
  try {
    assert.ok(api.address && typeof api.address === 'object');
    assert.ok(other.address && typeof other.address === 'object');
    const base = `http://127.0.0.1:${api.address.port}/api/v1`;
    const bob = `http://127.0.0.1:${other.address.port}/api/v1`;
    const first = (await read(await fetch(`${base}/chat`))).data;
    assert.equal(first.messages.length, 50);
    assert.equal(first.messages[0]!.sequence, 6);
    assert.equal(first.activeTask, null);
    assert.equal(first.latestTask.taskId, 'task-1');
    assert.equal(first.latestTask.reason, 'server_restarted');
    assert.equal(api.pendingTaskId, 'task-1');
    const task = (await read(await fetch(`${base}/tasks/task-1`))).data;
    assert.deepEqual(
      task.savedMessages.map((m: { sequence: number }) => m.sequence),
      [1, 2],
    );
    assert.equal(task.savedMessages[0]!.origin, 'interactive');
    assert.equal(task.savedMessages[0]!.requestId, 'request-1');
    assert.deepEqual(task.previews, []);
    assert.equal(task.revision, 2);
    assert.equal(task.runtimeTaskId, undefined);
    const request = (await read(await fetch(`${base}/chat/requests/request-1`))).data;
    assert.deepEqual(request.task, task);
    const older = (await read(await fetch(`${base}/chat/messages?before=${first.olderCursor}`)))
      .data;
    assert.deepEqual(
      older.messages.map((m: { sequence: number }) => m.sequence),
      [1, 2, 3, 4, 5],
    );
    assert.equal(older.olderCursor, null);
    assert.equal((await fetch(`${bob}/tasks/task-1`)).status, 404);
    assert.equal((await fetch(`${bob}/chat/requests/request-1`)).status, 404);
    assert.equal((await fetch(`${bob}/chat/messages?before=${first.olderCursor}`)).status, 400);
    assert.equal((await read(await fetch(`${base}/tasks/task-1`))).data.revision, 2);
  } finally {
    await other.close();
    await api.close();
    rmSync(f.directory, { recursive: true });
  }
});

test('request fingerprints, single active task, revisions and unique retry successor', async () => {
  const f = fixture();
  try {
    const task = seed(f, 'running');
    f.unit.run(({ tasks }) => {
      const previous = tasks.getRequest(f.scope, 'request-1')!;
      assert.deepEqual(tasks.recordRequest(previous), previous);
    });
    assert.throws(
      () =>
        f.unit.run(({ tasks }) =>
          tasks.recordRequest({
            ...tasks.getRequest(f.scope, 'request-1')!,
            body: { text: '不同输入' },
          }),
        ),
      (error) => error instanceof ChatApiError && error.code === 'request_conflict',
    );
    assert.throws(() =>
      f.unit.run(({ tasks }) =>
        tasks.insertTask({ ...task, taskId: 'parallel', requestId: 'parallel-request' }),
      ),
    );
    const failed = f.unit.run(({ tasks }) =>
      tasks.updateTask({ ...task, status: 'failed', canRetry: true }, 1),
    );
    assert.equal(failed.revision, 2);
    assert.equal(f.unit.run(({ tasks }) => tasks.updateTask(failed, 2)).revision, 2);
    assert.throws(() =>
      f.unit.run(({ tasks }) =>
        tasks.updateTask({ ...failed, status: 'running', canRetry: false }, 2),
      ),
    );
    assert.throws(() => f.unit.run(({ tasks }) => tasks.updateTask(failed, 1)));
    const revoked = f.unit.run(({ tasks }) => tasks.updateTask({ ...failed, canRetry: false }, 2));
    assert.equal(revoked.status, 'failed');
    assert.equal(revoked.revision, 3);
    f.unit.run(({ tasks }) =>
      tasks.insertTask({
        ...task,
        taskId: 'retry-1',
        requestId: 'retry-request-1',
        kind: 'retry',
        parentTaskId: task.taskId,
        status: 'failed',
      }),
    );
    assert.throws(() =>
      f.unit.run(({ tasks }) =>
        tasks.insertTask({
          ...task,
          taskId: 'retry-2',
          requestId: 'retry-request-2',
          kind: 'retry',
          parentTaskId: task.taskId,
          status: 'failed',
        }),
      ),
    );
    assert.equal(
      f.unit.run(({ tasks }) => tasks.getSuccessor(f.scope, task.taskId))?.taskId,
      'retry-1',
    );
  } finally {
    await f.system.close();
    rmSync(f.directory, { recursive: true });
  }
});

test('business messages and application records roll back together; participants expire', async () => {
  const f = fixture();
  try {
    const task = seed(f);
    assert.throws(() =>
      f.system.learning.chatTransactions.run(
        (database) => new SqliteTaskStore(database),
        (work, tasks) => {
          f.system.learning.chatTransactions.appendAssistant(work, {
            ...f.scope,
            operationId: 'rollback',
            content: '不应提交',
            references: [],
            taskId: task.taskId,
          });
          tasks.updateTask({ ...task, canRetry: false }, 1);
          tasks.recordRequest({
            ...f.scope,
            requestId: 'rollback-request',
            kind: 'stop',
            method: 'POST',
            path: '/stop',
            body: {},
            taskId: task.taskId,
            createdAt: task.createdAt,
          });
          throw new Error('Simulated failure');
        },
      ),
    );
    f.unit.run(({ tasks, getArtifacts }) => {
      assert.equal(tasks.getTask(f.scope, task.taskId)?.revision, 1);
      assert.equal(tasks.getRequest(f.scope, 'rollback-request'), null);
      assert.equal(getArtifacts(f.scope, task.taskId).messages.length, 1);
    });
    const escaped = f.unit.run(({ tasks }) => tasks);
    assert.throws(() => escaped.getPointer(f.scope), /expired/);
  } finally {
    await f.system.close();
    rmSync(f.directory, { recursive: true });
  }
});

test('DTO preserves legacy/local null attribution and immutable evidence locations', () => {
  const message: ChatMessage = {
    id: 'm',
    chatId: 'c',
    sequence: 1,
    role: 'assistant',
    format: 'markdown',
    content: '正文',
    createdAt: '2026-09-06T00:00:00.000Z',
    origin: { kind: 'legacy', requestId: null, taskId: null, draftId: null },
    references: [
      {
        title: '原始资料',
        originalUrl: 'https://example.com/doc',
        sourceType: 'official_documentation',
        publishedAt: null,
        text: '引用',
        documentVersionId: 'v1',
        chunkId: 'chunk1',
        location: { sectionPath: ['章节'], start: 0, end: 2 },
      },
    ],
  };
  const dto = messageDto(message);
  assert.equal(dto.origin, 'legacy');
  assert.equal(dto.requestId, null);
  assert.equal(dto.taskId, null);
  assert.equal(dto.draftId, null);
  assert.equal(dto.citations[0]!.citationId, 'c1');
  assert.deepEqual(dto.citations[0]!.location, message.references[0]!.location);
  assert.equal(
    messageDto({ ...message, origin: { ...message.origin, kind: 'local' } }).origin,
    'local',
  );
});
