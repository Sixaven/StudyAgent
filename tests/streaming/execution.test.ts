import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { loadConfig } from '../../src/bootstrap/config.js';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import type { ChatRun, ExecutionHooks } from '../../src/application/chat/services/execution.js';
import type { ExternalTask } from '../../src/application/chat/contracts.js';
import type { TaskSnapshot } from '../../src/infrastructure/http/chat/dto.js';

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

async function fixture(
  run: (
    task: ExternalTask,
    hooks: ExecutionHooks,
    signal: AbortSignal,
    system: ReturnType<typeof openBusinessSystem>,
  ) => ReturnType<ChatRun>,
) {
  const directory = mkdtempSync(join(tmpdir(), 'study-preview-'));
  const config = loadConfig({
    STUDY_DATABASE_PATH: join(directory, 'test.sqlite'),
    STUDY_RAW_FILES_PATH: join(directory, 'raw'),
  });
  const business = { config, sources: [] };
  const system = openBusinessSystem(business);
  const api = await openChatApi({
    userId: 'alice',
    port: 0,
    business,
    taskTimeoutMs: 5000,
    run: (task, _text, _session, hooks, signal) => run(task, hooks, signal, system),
  });
  assert.ok(api.address && typeof api.address === 'object');
  const base = `http://127.0.0.1:${api.address.port}/api/v1`;
  const chatId = (
    (await fetch(base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
  ).data.chatId;
  async function task(taskId: string) {
    const response = await fetch(base + '/tasks/' + taskId);
    return ((await response.json()) as { data: TaskSnapshot }).data;
  }
  return {
    base,
    chatId,
    task,
    async send() {
      const response = await fetch(base + '/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          expectedChatId: chatId,
          text: '了解 Agent',
        }),
      });
      assert.equal(response.status, 202);
      return ((await response.json()) as { data: { task: TaskSnapshot } }).data.task;
    },
    async finished(taskId: string) {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const current = await task(taskId);
        if (!['running', 'stopping'].includes(current.status)) {
          return current;
        }
        await delay(10);
      }
      throw new Error('Execution did not finish');
    },
    async close() {
      await api.close();
      await system.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function saveReply(
  system: ReturnType<typeof openBusinessSystem>,
  task: ExternalTask,
  content: string,
) {
  return system.learning.chat.appendAssistant({
    userId: task.userId,
    chatId: task.chatId,
    requestId: task.requestId,
    taskId: task.taskId,
    operationId: task.requestId + ':reply',
    content,
    references: [],
  });
}

test('HTTP and SSE recover published previews before a real SQLite message commit', async () => {
  const complete = gate();
  const generating = gate();
  const f = await fixture(async (task, hooks, _signal, system) => {
    hooks.preview!({ sourceId: 'reply', order: 1, text: '学' });
    await generating.waiting;
    hooks.preview!({ sourceId: 'reply', order: 1, text: '学习 Agent 的执行循环。' });
    await complete.waiting;
    const message = saveReply(system, task, '学习 Agent 的执行循环。');
    hooks.saved({ sourceId: 'reply', messageId: message.id });
    return { outcome: 'reply', runtimeReason: null, success: true };
  });
  try {
    const accepted = await f.send();
    const early = await f.task(accepted.taskId);
    assert.equal(early.previews.length, 1);
    const draftId = early.previews[0]!.draftId;
    assert.equal(early.savedMessages.filter((message) => message.role === 'assistant').length, 0);
    generating.release();
    await delay(130);
    const updated = await f.task(accepted.taskId);
    assert.equal(updated.revision, early.revision, 'preview updates must not write task revisions');
    assert.equal(updated.previews[0]!.text, '学习 Agent 的执行循环。');
    assert.ok(updated.streamRevision > early.streamRevision);
    const chat = (
      (await (await fetch(f.base + '/chat')).json()) as {
        data: { activeTask: TaskSnapshot; latestTask: TaskSnapshot };
      }
    ).data;
    assert.deepEqual(chat.activeTask.previews, updated.previews);
    assert.deepEqual(chat.latestTask.previews, updated.previews);

    const disconnected = await fetch(f.base + '/tasks/' + accepted.taskId + '/events');
    const reader = disconnected.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /学习 Agent 的执行循环/);
    await reader.cancel();
    assert.equal((await f.task(accepted.taskId)).status, 'running');

    const reconnected = await fetch(disconnected.url);
    const frames = reconnected.text();
    complete.release();
    const text = await frames;
    assert.match(text, /event: message_saved/);
    assert.ok(text.includes(`"committedDraftId":"${draftId}"`));
    const final = await f.finished(accepted.taskId);
    assert.equal(final.status, 'completed');
    assert.deepEqual(final.previews, []);
    assert.equal(final.streamRevision, 0);
    assert.equal(final.savedMessages.filter((message) => message.role === 'assistant').length, 1);
    assert.equal(final.savedMessages.at(-1)!.draftId, null);
  } finally {
    generating.release();
    complete.release();
    await f.close();
  }
});

test('stop freezes previews while cleanup is pending and clears them only at the terminal state', async () => {
  const cleanup = gate();
  const interrupted = gate();
  const f = await fixture(async (_task, hooks, signal) => {
    hooks.preview!({ sourceId: 'reply', order: 1, text: '已发布预览' });
    hooks.preview!({ sourceId: 'reply', order: 1, text: '尚未发布的更新' });
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
      } else {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }
    });
    assert.equal(hooks.preview!({ sourceId: 'reply', order: 1, text: '迟到内容' }), null);
    hooks.discardPreview!('reply', 'invalid_generation');
    interrupted.release();
    await cleanup.waiting;
    throw new Error('Cancelled');
  });
  try {
    const accepted = await f.send();
    const stopped = await fetch(f.base + '/tasks/' + accepted.taskId + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: randomUUID(),
        expectedChatId: (
          (await fetch(f.base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
        ).data.chatId,
      }),
    });
    assert.equal(stopped.status, 202);
    await interrupted.waiting;
    await delay(130);
    const stopping = await f.task(accepted.taskId);
    assert.equal(stopping.status, 'stopping');
    assert.equal(stopping.previews[0]!.text, '已发布预览');
    const busy = await fetch(f.base + '/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: randomUUID(),
        expectedChatId: f.chatId,
        text: '另一个问题',
      }),
    });
    assert.equal(busy.status, 409);
    cleanup.release();
    const final = await f.finished(accepted.taskId);
    assert.equal(final.status, 'cancelled');
    assert.deepEqual(final.previews, []);
    assert.equal(final.savedMessages.filter((message) => message.role === 'assistant').length, 0);
  } finally {
    cleanup.release();
    await f.close();
  }
});

test('execution failure preserves committed replies and removes unrelated uncommitted previews', async () => {
  const fail = gate();
  const f = await fixture(async (task, hooks, _signal, system) => {
    hooks.preview!({ sourceId: 'saved', order: 1, text: '第一条回复' });
    const message = saveReply(system, task, '第一条回复');
    hooks.saved({ sourceId: 'saved', messageId: message.id });
    hooks.preview!({ sourceId: 'unfinished', order: 2, text: '第二条生成中' });
    await fail.waiting;
    throw new Error('Generation failed');
  });
  try {
    const accepted = await f.send();
    const running = await f.task(accepted.taskId);
    assert.equal(running.previews.length, 1);
    assert.equal(running.previews[0]!.text, '第二条生成中');
    assert.equal(running.savedMessages.at(-1)!.content, '第一条回复');
    fail.release();
    const final = await f.finished(accepted.taskId);
    assert.equal(final.status, 'failed');
    assert.deepEqual(final.previews, []);
    assert.equal(final.savedMessages.at(-1)!.content, '第一条回复');
  } finally {
    fail.release();
    await f.close();
  }
});

test('reusing a saved artifact still delivers the current preview association at the same durable revision', async () => {
  const reuse = gate();
  const f = await fixture(async (task, hooks, _signal, system) => {
    const message = saveReply(system, task, '正式回复');
    hooks.saved();
    hooks.preview!({ sourceId: 'reuse', order: 1, text: '重复生成的预览' });
    await reuse.waiting;
    hooks.saved({ sourceId: 'reuse', messageId: message.id });
    return { outcome: 'reply', runtimeReason: null, success: true };
  });
  try {
    const accepted = await f.send();
    const running = await f.task(accepted.taskId);
    const draftId = running.previews[0]!.draftId;
    const response = await fetch(f.base + '/tasks/' + accepted.taskId + '/events');
    const reading = response.text();
    reuse.release();
    const frames = await reading;
    assert.match(frames, /event: message_saved/);
    assert.ok(frames.includes(`"committedDraftId":"${draftId}"`));
    assert.ok(frames.includes(`"taskRevision":${running.revision}`));
    const final = await f.finished(accepted.taskId);
    assert.equal(final.savedMessages.filter((message) => message.role === 'assistant').length, 1);
    assert.deepEqual(final.previews, []);
  } finally {
    reuse.release();
    await f.close();
  }
});
