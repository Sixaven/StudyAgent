import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chatFixture } from '../../../../scripts/support/langchain/chat-fixture.js';
import { openChatApi } from '../../../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../../../src/bootstrap/business.js';
import { createResetUnit } from '../../../../src/bootstrap/debug/reset-unit.js';
import { DebugResetService } from '../../../../src/application/debug/services/reset.js';
import { ChatWriteGate } from '../../../../src/application/chat/services/write-gate.js';

test('reset waits for complete execution cleanup, shares request and gates all new writes', async () => {
  const f = await chatFixture();
  await f.api.close();
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let aborted!: () => void;
  const stopped = new Promise<void>((resolve) => {
    aborted = resolve;
  });
  const api = await openChatApi({
    userId: 'alice',
    port: 0,
    business: f.business,
    run: async (_task, _text, _session, hooks, signal) => {
      started();
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted();
            resolve();
          },
          { once: true },
        ),
      );
      await cleanup;
      hooks.saved();
      return { outcome: 'reply', success: false, runtimeReason: 'cancelled' };
    },
  });
  try {
    assert.ok(api.address && typeof api.address === 'object');
    const base = `http://127.0.0.1:${api.address.port}/api/v1`;
    const post = (path: string, body: unknown, signal?: AbortSignal) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    const send = { requestId: randomUUID(), expectedChatId: f.chatId, text: '旧任务' };
    const accepted = (await post('/chat/messages', send).then((r) => r.json())) as any;
    await ready;
    const events = await fetch(base + '/tasks/' + accepted.data.task.taskId + '/events');
    assert.equal(events.status, 200);
    const oldStream = events.text();
    void oldStream.catch(() => {});
    const reset = { requestId: randomUUID(), expectedChatId: f.chatId };
    const first = post('/debug/reset-learning', reset);
    await Promise.race([
      stopped,
      first.then((response) =>
        assert.fail('reset responded before execution drained: ' + response.status),
      ),
    ]);
    const running = await fetch(base + '/debug/reset-learning/requests/' + reset.requestId);
    assert.equal(running.status, 202);
    assert.equal(((await running.json()) as any).data.phase, 'stopping');
    assert.equal(
      ((await fetch(base + '/chat').then((r) => r.json())) as any).data.chatId,
      f.chatId,
    );
    for (const path of [
      '/chat/messages',
      '/tasks/' + accepted.data.task.taskId + '/stop',
      '/tasks/' + accepted.data.task.taskId + '/retry',
    ]) {
      const body =
        path === '/chat/messages'
          ? { ...send, requestId: randomUUID() }
          : { requestId: randomUUID(), expectedChatId: f.chatId };
      const rejected = await post(path, body);
      assert.equal(rejected.status, 409);
      assert.equal(((await rejected.json()) as any).error.code, 'reset_in_progress');
    }
    const conflict = await post('/debug/reset-learning', { ...reset, expectedChatId: 'different' });
    assert.equal(((await conflict.json()) as any).error.code, 'request_conflict');
    const other = await post('/debug/reset-learning', { ...reset, requestId: randomUUID() });
    assert.equal(((await other.json()) as any).error.code, 'reset_in_progress');
    const replay = post('/debug/reset-learning', reset);
    const abort = new AbortController();
    const disconnected = post('/debug/reset-learning', reset, abort.signal);
    void disconnected.catch(() => {});
    await delay(20);
    abort.abort();
    await assert.rejects(disconnected);
    assert.equal(
      (await fetch(base + '/debug/reset-learning/requests/' + reset.requestId)).status,
      202,
    );
    release();
    const result = await first;
    assert.equal(result.status, 200);
    const receipt = (await result.json()) as any;
    assert.deepEqual(await replay.then((r) => r.json()), receipt);
    assert.equal((await fetch(base + '/tasks/' + accepted.data.task.taskId)).status, 404);
    assert.equal((await fetch(base + '/debug/tasks/' + accepted.data.task.taskId)).status, 404);
    assert.match(await oldStream, /event: task_finished/);
    assert.equal(
      (await fetch(base + '/tasks/' + accepted.data.task.taskId + '/events')).status,
      404,
    );
    const stale = await post('/chat/messages', send);
    assert.equal(((await stale.json()) as any).error.code, 'stale_chat');
    const current = await post('/chat/messages', {
      requestId: randomUUID(),
      expectedChatId: receipt.data.chatId,
      text: '新任务',
    });
    assert.equal(current.status, 202);
  } finally {
    release();
    await api.close();
    await f.close();
  }
});

test('HTTP wait timeout leaves registered reset running; cache failure cannot undo committed receipt', async () => {
  const f = await chatFixture();
  await f.api.close();
  const system = openBusinessSystem(f.business);
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const gate = new ChatWriteGate();
    const service = new DebugResetService(
      createResetUnit(system, 'alice'),
      { block: () => gate.block(), drain: () => cleanup, release: () => gate.release() },
      () => {
        throw new Error('cache fault');
      },
    );
    const input = { requestId: randomUUID(), expectedChatId: f.chatId };
    const promise = service.start(input);
    assert.equal(service.start(input), promise);
    await assert.rejects(
      service.wait(input, 10),
      (error: any) => error.code === 'reset_wait_timeout',
    );
    assert.equal(service.lookup(input.requestId).status, 'running');
    assert.throws(
      () => gate.assertWritable(),
      (error: any) => error.code === 'reset_in_progress',
    );
    release();
    const receipt = await promise;
    assert.equal(receipt.status, 'completed');
    assert.deepEqual(service.lookup(input.requestId), receipt);
    gate.assertWritable();
    assert.deepEqual(await service.start(input), receipt);
  } finally {
    release();
    await system.close();
    await f.close();
  }
});

test('strict reset inputs and missing receipts are explicit; resetting read-only service is supported', async () => {
  const f = await chatFixture();
  await f.api.close();
  const api = await openChatApi({ userId: 'alice', business: f.business, port: 0 });
  try {
    assert.ok(api.address && typeof api.address === 'object');
    const base = `http://127.0.0.1:${api.address.port}/api/v1/debug`;
    const post = (body: unknown) =>
      fetch(base + '/reset-learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const body of [
      { requestId: randomUUID() },
      { requestId: 'bad', expectedChatId: f.chatId },
      { requestId: randomUUID(), expectedChatId: '' },
      { requestId: randomUUID(), expectedChatId: f.chatId, extra: true },
    ]) {
      assert.equal((await post(body)).status, 400);
    }
    assert.equal((await fetch(base + '/reset-learning/requests/' + randomUUID())).status, 404);
    const stale = await post({ requestId: randomUUID(), expectedChatId: 'old' });
    assert.equal(((await stale.json()) as any).error.code, 'stale_chat');
    assert.equal((await post({ requestId: randomUUID(), expectedChatId: f.chatId })).status, 200);
  } finally {
    await api.close();
    await f.close();
  }
});

test('shutdown refuses new resets while waiting for an already registered reset', async () => {
  const f = await chatFixture();
  await f.api.close();
  const system = openBusinessSystem(f.business);
  let release!: () => void;
  const draining = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const gate = new ChatWriteGate();
    const service = new DebugResetService(
      createResetUnit(system, 'alice'),
      { block: () => gate.block(), drain: () => draining, release: () => gate.release() },
      () => {},
    );
    const input = { requestId: randomUUID(), expectedChatId: f.chatId };
    const pending = service.start(input);
    let closed = false;
    const closing = service.shutdown().then(() => {
      closed = true;
    });
    await delay(10);
    assert.equal(closed, false);
    assert.throws(
      () => service.start({ requestId: randomUUID(), expectedChatId: f.chatId }),
      (error: any) => error.code === 'unavailable',
    );
    release();
    const receipt = await pending;
    await closing;
    assert.equal(closed, true);
    assert.deepEqual(service.lookup(input.requestId), receipt);
    assert.throws(
      () => service.start({ requestId: randomUUID(), expectedChatId: receipt.chatId }),
      (error: any) => error.code === 'unavailable',
    );
  } finally {
    release();
    await system.close();
    await f.close();
  }
});

test('API close waits for reset and execution before releasing the database', async () => {
  const f = await chatFixture();
  await f.api.close();
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let cancelled!: () => void;
  const stopped = new Promise<void>((resolve) => {
    cancelled = resolve;
  });
  const api = await openChatApi({
    userId: 'alice',
    port: 0,
    business: f.business,
    run: async (_task, _text, _session, hooks, signal) => {
      started();
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            cancelled();
            resolve();
          },
          { once: true },
        ),
      );
      await cleanup;
      hooks.saved();
      return { outcome: 'reply', success: false, runtimeReason: 'cancelled' };
    },
  });
  try {
    assert.ok(api.address && typeof api.address === 'object');
    const base = `http://127.0.0.1:${api.address.port}/api/v1`;
    const post = (path: string, body: unknown) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal(
      (
        await post('/chat/messages', {
          requestId: randomUUID(),
          expectedChatId: f.chatId,
          text: '旧任务',
        })
      ).status,
      202,
    );
    await ready;
    const input = { requestId: randomUUID(), expectedChatId: f.chatId };
    const resetting = post('/debug/reset-learning', input);
    void resetting.catch(() => {});
    await stopped;
    let closed = false;
    const closing = api.close();
    assert.equal(api.close(), closing);
    void closing.then(() => {
      closed = true;
    });
    await delay(10);
    assert.equal(closed, false);
    release();
    await closing;
    await resetting.catch(() => null);
    const reopened = await openChatApi({ userId: 'alice', business: f.business, port: 0 });
    try {
      assert.ok(reopened.address && typeof reopened.address === 'object');
      const response = await fetch(
        `http://127.0.0.1:${reopened.address.port}/api/v1/debug/reset-learning/requests/${input.requestId}`,
      );
      assert.equal(response.status, 200);
      assert.notEqual(((await response.json()) as any).data.chatId, f.chatId);
    } finally {
      await reopened.close();
    }
  } finally {
    release();
    await api.close();
    await f.close();
  }
});

test('failed drain removes request registration and can resume while keeping writes blocked', async () => {
  const f = await chatFixture();
  await f.api.close();
  const system = openBusinessSystem(f.business);
  let attempts = 0;
  try {
    const gate = new ChatWriteGate();
    const service = new DebugResetService(
      createResetUnit(system, 'alice'),
      {
        block: () => gate.block(),
        drain: async () => {
          attempts++;
          if (attempts === 1) {
            throw new Error('idle not confirmed');
          }
        },
        release: () => gate.release(),
      },
      () => {},
    );
    const input = { requestId: randomUUID(), expectedChatId: f.chatId };
    await assert.rejects(service.start(input), (error: any) => error.code === 'unavailable');
    assert.throws(
      () => service.lookup(input.requestId),
      (error: any) => error.code === 'reset_receipt_not_found',
    );
    assert.throws(
      () => gate.assertWritable(),
      (error: any) => error.code === 'reset_in_progress',
    );
    assert.equal((await service.start(input)).status, 'completed');
    gate.assertWritable();
    assert.equal(attempts, 2);
  } finally {
    await system.close();
    await f.close();
  }
});
