import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatFixture } from '../../../scripts/support/langchain/chat-fixture.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { loadDebugConfig } from '../../../src/bootstrap/debug/config.js';
import { withExecutionObservation } from '../../../src/agent/observability/scope.js';
import { callChatModel } from '../../../src/agent/chat/routing/router.js';
import { MemoryTraceStore } from '../../../src/infrastructure/debug/memory-trace-store.js';
import { openChatApi } from '../../../src/bootstrap/chat/api.js';
import { createEventProjection } from '../../../src/infrastructure/debug/event-projection.js';
import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';

test('HTTP debug call exposes token identity while script usage remains unknown', async () => {
  const f = await chatFixture(createScriptEngine('manual', createChatScript()), 10_000, true, {
    context: configuredContext(loadModelConfig()),
  });
  try {
    const accepted = await f.post('学习 Agent');
    const taskId = accepted.data.task.taskId;
    await f.finished(taskId);
    const trace = (await fetch(f.base + '/debug/tasks/' + taskId).then((response) =>
      response.json(),
    )) as any;
    assert.ok(trace.data.modelCalls.length > 0);
    for (const call of trace.data.modelCalls) {
      const read = (await fetch(
        f.base + '/debug/tasks/' + taskId + '/model-calls/' + call.callId,
      ).then((response) => response.json())) as any;
      assert.equal(read.data.budget.estimateUnit, 'tokens');
      assert.equal(read.data.budget.tokenizer.profile, 'deepseek-v41-text');
      assert.equal(read.data.usage, null);
      assert.doesNotMatch(JSON.stringify(read.data.budget), /directory|encodeText|tokenIds/);
    }
  } finally {
    await f.close();
  }
});

test('cancelled tools keep a distinct public result status', async () => {
  const store = new MemoryTraceStore(loadDebugConfig());
  const scope = { userId: 'a', chatId: 'c', taskId: 't' };
  store.begin(scope);
  await createEventProjection(
    store,
    'instance',
    'script',
    65536,
  )(scope, {
    kind: 'agent',
    event: {
      type: 'tool_finished',
      taskId: 'runtime',
      observation: {
        callId: 'tool-call',
        toolName: 'lookup',
        round: 1,
        validation: 'not_run',
        result: { status: 'unavailable', reason: 'Call cancelled' },
        elapsedMs: 1,
        inputSummary: '',
        outputSummary: 'Call cancelled',
      },
    },
  });
  assert.equal(store.read(scope).events[0]!.tool!.resultStatus, 'cancelled');
});

test('sync and async observer failures never retry or mutate model input', async () => {
  for (const asynchronous of [false, true]) {
    let calls = 0;
    const context = {
      system: 'CHAT_ROUTER',
      messages: [{ role: 'user' as const, text: '原始输入' }],
      tools: [],
    };
    const result = await withExecutionObservation(
      { userId: 'alice', chatId: 'chat', taskId: 'task' },
      (_scope, record) => {
        if (record.kind === 'model_started' && record.context) {
          (record.context as any).system = 'changed';
        }
        if (asynchronous) {
          return Promise.reject(new Error('sink rejected'));
        }
        throw new Error('sink threw');
      },
      () =>
        callChatModel(
          async (input) => {
            calls++;
            assert.equal(input.system, 'CHAT_ROUTER');
            return { kind: 'final', text: 'ok' };
          },
          context,
          new AbortController().signal,
        ),
    );
    assert.equal(result.kind, 'final');
    if (result.kind === 'final') {
      assert.equal(result.text, 'ok');
    }
    assert.equal(calls, 1);
    assert.equal(context.system, 'CHAT_ROUTER');
  }
});

test('cache snapshots isolate callers and oversized records consume no unbounded memory', () => {
  const config = {
    ...loadDebugConfig(),
    maxBytesPerTask: 8192,
    maxEventPageBytes: 4096,
    maxModelPreviewBytes: 4096,
  };
  const store = new MemoryTraceStore(config);
  const scope = { userId: 'a', chatId: 'c', taskId: 't' };
  store.begin(scope);
  for (let count = 0; count < 30; count++) {
    store.append(scope, {
      taskId: 't',
      runtimeTaskId: null,
      occurredAt: new Date().toISOString(),
      stage: 'route',
      kind: 'route_resolved',
      round: null,
      callId: null,
      summary: '😀'.repeat(100),
      elapsedMs: null,
      tool: null,
    });
  }
  const snapshot = store.read(scope);
  assert.ok(
    Buffer.byteLength(JSON.stringify({ events: snapshot.events, calls: snapshot.calls })) <=
      config.maxBytesPerTask,
  );
  assert.ok(snapshot.droppedEventCount > 0);
  snapshot.events.length = 0;
  assert.ok(store.read(scope).events.length > 0);
  store.clearChat('other', 'c');
  assert.equal(store.read(scope).traceAvailability, 'available');
  store.clearChat('a', 'c');
  assert.equal(store.read(scope).traceAvailability, 'unavailable');
});

test('oversized tool details truncate while retaining event identity and result', () => {
  const store = new MemoryTraceStore({ ...loadDebugConfig(), maxEventPageBytes: 4096 });
  const scope = { userId: 'a', chatId: 'c', taskId: 't' };
  store.begin(scope);
  store.append(scope, {
    taskId: 't',
    runtimeTaskId: 'runtime',
    stage: 'learning',
    kind: 'tool_finished',
    round: 1,
    callId: 'tool-call',
    summary: 'lookup',
    elapsedMs: 1,
    occurredAt: new Date().toISOString(),
    tool: {
      name: 'lookup',
      inputSummary: '😀'.repeat(5000),
      validation: 'valid',
      resultStatus: 'succeeded',
      outputSummary: '中'.repeat(5000),
      evidence: [],
      truncated: false,
    },
  });
  const snapshot = store.read(scope);
  assert.equal(snapshot.events.length, 1);
  const event = snapshot.events[0]!;
  assert.equal(event.callId, 'tool-call');
  assert.equal(event.tool!.resultStatus, 'succeeded');
  assert.equal(event.tool!.truncated, true);
  assert.doesNotMatch(event.tool!.inputSummary, /\uFFFD/);
  assert.ok(Buffer.byteLength(JSON.stringify(event)) <= 2048);
});

test('restart keeps persistent task and clearly reports missing volatile trace', async () => {
  const f = await chatFixture();
  try {
    const accepted = await f.post('你好');
    await f.finished(accepted.data.task.taskId);
    await f.api.close();
    const api = await openChatApi({ userId: 'alice', business: f.business, port: 0 });
    try {
      assert.ok(api.address && typeof api.address === 'object');
      const base = `http://127.0.0.1:${api.address.port}/api/v1/debug/tasks/${accepted.data.task.taskId}`;
      const { data } = (await fetch(base).then((r) => r.json())) as any;
      assert.equal(data.task.status, 'completed');
      assert.equal(data.traceUnavailableReason, 'not_recorded');
      const page = (await fetch(base + '/events').then((r) => r.json())) as any;
      assert.deepEqual(page.data.events, []);
    } finally {
      await api.close();
    }
  } finally {
    await f.close();
  }
});

for (const engine of ['manual', 'langchain'] as const) {
  test(`${engine}: trace joins external tasks, stages, tools and model calls`, async () => {
    const f = await chatFixture(createScriptEngine(engine, createChatScript()));
    try {
      const empty = await fetch(f.base + '/debug/tasks/latest');
      assert.equal(empty.status, 200);
      const initial = (await empty.json()) as any;
      assert.equal(initial.data.task, null);
      assert.equal(initial.data.traceAvailability, 'unavailable');
      assert.equal(initial.data.traceUnavailableReason, 'no_task');
      const accepted = await f.post('学习 Agent');
      await f.finished(accepted.data.task.taskId);
      const latest = (await fetch(f.base + '/debug/tasks/latest').then((r) => r.json())) as any;
      assert.equal(latest.data.task.taskId, accepted.data.task.taskId);
      assert.equal(latest.data.traceAvailability, 'available');
      assert.equal(latest.data.traceUnavailableReason, null);
      const url = f.base + '/debug/tasks/' + accepted.data.task.taskId;
      const { data } = (await fetch(url).then((r) => r.json())) as any;
      assert.equal(data.task.taskId, accepted.data.task.taskId);
      assert.equal(data.task.status, 'completed');
      assert.equal(data.traceAvailability, 'available');
      assert.equal(data.traceUnavailableReason, null);
      assert.ok(data.modelCalls.some((c: any) => c.stage === 'route'));
      assert.ok(data.modelCalls.some((c: any) => c.stage === 'learning'));
      const page = (await fetch(url + '/events?limit=100').then((r) => r.json())) as any;
      assert.equal(page.data.traceAvailability, 'available');
      assert.equal(page.data.traceUnavailableReason, null);
      assert.ok(page.data.events.some((e: any) => e.kind === 'tool_finished' && e.tool));
      assert.ok(page.data.events.some((e: any) => e.kind === 'task_finished'));
      assert.deepEqual(
        page.data.events.map((e: any) => e.taskId),
        page.data.events.map(() => accepted.data.task.taskId),
      );
      assert.equal(
        new Set(page.data.events.map((e: any) => e.eventId)).size,
        page.data.events.length,
      );
      const next = (await fetch(url + '/events?after=' + page.data.nextAfter).then((r) =>
        r.json(),
      )) as any;
      assert.deepEqual(next.data.events, []);
      assert.equal(next.data.nextAfter, page.data.nextAfter);
      for (const query of [
        'after=-1',
        'after=9007199254740992',
        'limit=101',
        'limit=1&limit=2',
        'foo=1',
      ]) {
        assert.equal((await fetch(url + '/events?' + query)).status, 400);
      }
      assert.equal((await fetch(f.base + '/debug/tasks/unknown')).status, 404);
    } finally {
      await f.close();
    }
  });
}

test('bounded records report gaps and task eviction without changing saved results', async () => {
  const f = await chatFixture(createChatScript(), 5000, true, {
    debug: { ...loadDebugConfig(), maxTasksPerUser: 1, maxEventsPerTask: 3 },
  });
  try {
    const first = await f.post('学习 Agent');
    assert.equal((await f.finished(first.data.task.taskId)).status, 'completed');
    const page = (await fetch(f.base + '/debug/tasks/' + first.data.task.taskId + '/events').then(
      (r) => r.json(),
    )) as any;
    assert.equal(page.data.events.length, 3);
    assert.ok(page.data.droppedEventCount > 0);
    assert.equal(page.data.truncated, true);
    const second = await f.post('继续');
    await f.finished(second.data.task.taskId);
    const evicted = (await fetch(f.base + '/debug/tasks/' + first.data.task.taskId).then((r) =>
      r.json(),
    )) as any;
    assert.equal(evicted.data.task.status, 'completed');
    assert.equal(evicted.data.traceUnavailableReason, 'expired_or_restarted');
  } finally {
    await f.close();
  }
});

test('event paging counts UTF-8 bytes of the complete HTTP envelope', async () => {
  const f = await chatFixture(createChatScript(), 5000, true, {
    debug: { ...loadDebugConfig(), maxEventPageBytes: 4096 },
  });
  try {
    const accepted = await f.post('学习 Agent');
    await f.finished(accepted.data.task.taskId);
    let after = 0;
    const ids: number[] = [];
    let pages = 0;
    for (;;) {
      const response = await fetch(
        f.base +
          '/debug/tasks/' +
          accepted.data.task.taskId +
          '/events?after=' +
          after +
          '&limit=100',
      );
      const text = await response.text();
      assert.ok(Buffer.byteLength(text) <= 4096);
      const { data } = JSON.parse(text);
      ids.push(...data.events.map((event: any) => event.eventId));
      pages++;
      if (!data.hasMore) {
        break;
      }
      assert.ok(data.nextAfter > after);
      after = data.nextAfter;
      assert.ok(pages < 100);
    }
    assert.ok(pages > 1);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(
      ids,
      [...ids].sort((a, b) => a - b),
    );
  } finally {
    await f.close();
  }
});
