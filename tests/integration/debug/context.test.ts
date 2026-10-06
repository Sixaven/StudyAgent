import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chatFixture } from '../../../scripts/support/langchain/chat-fixture.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import type { ContextSnapshot } from '../../../src/agent/contracts.js';
import { modelPreview, debugBudget } from '../../../src/infrastructure/debug/model-preview.js';
import { MemoryTraceStore } from '../../../src/infrastructure/debug/memory-trace-store.js';
import { createEventProjection } from '../../../src/infrastructure/debug/event-projection.js';
import { loadDebugConfig } from '../../../src/bootstrap/debug/config.js';
import { withExecutionObservation } from '../../../src/agent/observability/scope.js';
import { withModelCall } from '../../../src/agent/context/diagnostics.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import {
  createLangChainChatModel,
  asProjectModel,
} from '../../../src/infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { SqliteDatabase } from '../../../src/infrastructure/sqlite/connection/database.js';

test('debug budget normalizes old identity and copies only safe tokenizer metadata', () => {
  const old = { estimatedInput: 20, inputLimit: 100, removed: [], retained: [] };
  assert.equal((debugBudget(old) as unknown as { tokenizer: unknown }).tokenizer, null);
  const tokenizer = {
    profile: 'fixture',
    tokenizerRevision: '1',
    templateRevision: 'approximate',
    directory: 'private-local-path',
  };
  const budget = debugBudget({
    ...old,
    estimateUnit: 'tokens',
    estimatorKind: 'model_tokenizer',
    tokenizer,
  });
  assert.deepEqual((budget as unknown as { tokenizer: unknown }).tokenizer, {
    profile: 'fixture',
    tokenizerRevision: '1',
    templateRevision: 'approximate',
  });
  tokenizer.profile = 'changed';
  assert.doesNotMatch(JSON.stringify(budget), /private-local-path|changed/);
});

test('preview allowlist strips credentials and reasoning and cuts at UTF-8 boundaries', () => {
  const preview = modelPreview(
    'provider_request',
    {
      model: 'test',
      headers: { Authorization: 'Bearer secret' },
      api_key: 'private',
      messages: [
        {
          role: 'assistant',
          content: '😀'.repeat(1000),
          reasoning_content: 'private thought',
          api_key: 'nested secret',
        },
      ],
    },
    false,
    1000,
  );
  assert.equal(preview.submitted, false);
  assert.equal(preview.redacted, true);
  assert.equal(preview.truncated, true);
  assert.ok(preview.originalBytes > 1000);
  assert.ok(Buffer.byteLength(preview.text) <= 1000);
  assert.doesNotMatch(preview.text, /private|Bearer|\uFFFD/);
  assert.ok(preview.redactedFields.includes('headers'));
  assert.ok(preview.redactedFields.includes('messages.0.reasoning_content'));
});

for (const engine of ['manual', 'langchain'] as const) {
  test(`${engine}: final provider input, partial usage and local rejection are observed without credentials`, async () => {
    const config = {
      ...loadModelConfig(),
      apiKeyEnv: 'TEST_DEBUG_KEY',
      model: 'deepseek-v4-flash',
      baseUrl: 'https://local.invalid/v1',
      contextTokens: 20000,
      maxOutputTokens: 512,
    };
    let requests = 0;
    let wire: any;
    const request: typeof fetch = async (_target, init) => {
      requests++;
      wire = JSON.parse(String(init?.body));
      return new Response(
        'data: ' +
          JSON.stringify({
            choices: [
              { index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null },
            ],
          }) +
          '\n\n' +
          'data: ' +
          JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
          '\n\n' +
          'data: ' +
          JSON.stringify({ choices: [], usage: { prompt_tokens: 12 } }) +
          '\n\n' +
          'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    };
    const options = { environment: { TEST_DEBUG_KEY: 'sk-privatecredential' }, fetch: request };
    const model =
      engine === 'manual'
        ? createChatModel(config, options)
        : asProjectModel(createLangChainChatModel(config, options));
    const scope = { userId: 'a', chatId: 'c', taskId: 't' };
    const store = new MemoryTraceStore(loadDebugConfig());
    store.begin(scope);
    const observer = createEventProjection(store, 'instance', 'local-test', 65536);
    const context = {
      system: 'test',
      messages: [{ role: 'user' as const, text: 'hello' }],
      tools: [],
    };
    const signal = new AbortController().signal;
    await withExecutionObservation(scope, observer, () =>
      withModelCall({ context, stage: 'route', signal }, () => model(context, signal)),
    );
    assert.equal(requests, 1);
    const call = store.read(scope).calls[0]!;
    assert.equal(call.preview?.source, 'provider_request');
    assert.equal(call.preview?.submitted, true);
    assert.deepEqual(JSON.parse(call.preview!.text).messages, wire.messages);
    assert.doesNotMatch(call.preview!.text, /privatecredential/);
    assert.equal(call.call.status, 'succeeded');
    assert.equal(call.budget?.estimateUnit, 'tokens');
    assert.equal(call.budget?.tokenizer?.profile, 'deepseek-v41-text');
    assert.notEqual(call.budget?.estimatedInput, call.usage?.inputTokens);
    assert.equal(call.usage?.inputTokens, 12);
    assert.equal(call.usage?.outputTokens, null);
    assert.equal(call.usage?.totalTokens, null);
    const huge = { ...context, messages: [{ role: 'user' as const, text: '长'.repeat(40000) }] };
    await assert.rejects(
      withExecutionObservation(scope, observer, () =>
        withModelCall({ context: huge, stage: 'route', signal }, () => model(huge, signal)),
      ),
    );
    assert.equal(requests, 1);
    const rejected = store.read(scope).calls.at(-1)!;
    assert.equal(rejected.call.status, 'rejected');
    assert.equal(rejected.rejectionSource, 'local');
    assert.equal(rejected.preview?.submitted, false);
    assert.equal(rejected.preview?.truncated, true);
  });
}

for (const engine of ['manual', 'langchain'] as const) {
  test(`${engine}: current facts and actual script input remain distinct read-only snapshots`, async () => {
    const inputs: ContextSnapshot[] = [];
    const script = createChatScript();
    const f = await chatFixture(
      createScriptEngine(engine, async (context, signal) => {
        inputs.push(structuredClone(context));
        return script(context, signal);
      }),
    );
    try {
      const initial = await fetch(f.base + '/debug/learning-context');
      assert.equal(initial.status, 200);
      const { data: empty } = (await initial.json()) as any;
      assert.equal(empty.scope, null);
      assert.equal(empty.stateVersion, null);
      assert.equal(empty.learning, null);
      const accepted = await f.post('学习 Agent');
      await f.finished(accepted.data.task.taskId);
      const { data: facts } = (await fetch(f.base + '/debug/learning-context').then((r) =>
        r.json(),
      )) as any;
      assert.equal(facts.chatId, f.chatId);
      assert.equal(facts.scope.sessionId, facts.learning.session.sessionId);
      assert.equal(facts.learning.currentStep.status, 'awaiting_answer');
      assert.equal(facts.learning.currentStep.hasEvaluation, false);
      const taskUrl = f.base + '/debug/tasks/' + accepted.data.task.taskId;
      const { data: trace } = (await fetch(taskUrl).then((r) => r.json())) as any;
      assert.equal(trace.modelCalls.length, inputs.length);
      for (let i = 0; i < inputs.length; i++) {
        const { data: call } = (await fetch(
          taskUrl + '/model-calls/' + trace.modelCalls[i].callId,
        ).then((r) => r.json())) as any;
        assert.equal(call.preview.source, 'script_context');
        assert.equal(call.preview.submitted, true);
        const preview = JSON.parse(call.preview.text);
        assert.equal(preview.system, inputs[i]!.system);
        assert.deepEqual(preview.messages, inputs[i]!.messages);
        assert.deepEqual(preview.tools, inputs[i]!.tools);
        assert.equal(call.usage, null);
        assert.ok(call.budget);
        assert.equal(call.stateVersion, inputs[i]!.facts?.stateVersion ?? null);
      }
      const firstPreview = (await fetch(
        taskUrl + '/model-calls/' + trace.modelCalls[0].callId,
      ).then((r) => r.json())) as any;
      const calls = inputs.length;
      assert.equal((await fetch(taskUrl + '/model-calls/missing')).status, 404);
      await fetch(f.base + '/debug/learning-context');
      assert.equal(inputs.length, calls);
      const answered = await f.post('回答：工具由业务服务受控执行，模型不能直接写长期掌握度');
      await f.finished(answered.data.task.taskId);
      const after = (await fetch(f.base + '/debug/learning-context').then((r) => r.json())) as any;
      assert.ok(after.data.stateVersion > facts.stateVersion);
      assert.equal(after.data.scope.sessionId, facts.scope.sessionId);
      assert.equal(after.data.learning.session.status, 'completed');
      assert.ok(after.data.learning.mastery);
      assert.equal(after.data.learning.pendingReview.status, 'pending');
      const oldPreview = (await fetch(taskUrl + '/model-calls/' + trace.modelCalls[0].callId).then(
        (r) => r.json(),
      )) as any;
      assert.deepEqual(oldPreview.data.preview, firstPreview.data.preview);
      const reset = await fetch(f.base + '/debug/reset-learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: randomUUID(), expectedChatId: f.chatId }),
      });
      assert.equal(reset.status, 200);
      const cleared = (await fetch(f.base + '/debug/learning-context').then((r) =>
        r.json(),
      )) as any;
      assert.equal(cleared.data.scope, null);
      assert.equal(cleared.data.learning, null);
      assert.equal(
        (await fetch(taskUrl + '/model-calls/' + trace.modelCalls[0].callId)).status,
        404,
      );
      const next = await f.post('学习 Agent');
      assert.equal(next.response.status, 202);
      assert.equal((await f.finished(next.data.task.taskId)).status, 'completed');
      const newTrace = (await fetch(f.base + '/debug/tasks/latest').then((r) => r.json())) as any;
      assert.notEqual(newTrace.data.chatId, f.chatId);
      assert.equal(newTrace.data.task.taskId, next.data.task.taskId);
      assert.ok(newTrace.data.modelCalls.length > 0);
      const learned = (await fetch(f.base + '/debug/learning-context').then((r) =>
        r.json(),
      )) as any;
      assert.notEqual(learned.data.scope.sessionId, facts.scope.sessionId);
    } finally {
      await f.close();
    }
  });
}

test('current facts truncate summaries and storage failures never become empty learning', async () => {
  const f = await chatFixture();
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    const database = new SqliteDatabase(f.business.config.databasePath);
    try {
      database.connection
        .prepare(
          "UPDATE learning_sessions SET data = json_set(data, '$.goal', ?) WHERE user_id = ?",
        )
        .run('😀'.repeat(5000), 'alice');
      const { data } = (await fetch(f.base + '/debug/learning-context').then((r) =>
        r.json(),
      )) as any;
      assert.equal(data.learning.truncated, true);
      assert.ok(Buffer.byteLength(data.learning.session.goal) <= 4096);
      assert.doesNotMatch(data.learning.session.goal, /\uFFFD/);
      database.connection.exec('ALTER TABLE learning_steps RENAME TO debug_fault_steps');
      try {
        const response = await fetch(f.base + '/debug/learning-context');
        assert.equal(response.status, 503);
        assert.equal(((await response.json()) as any).error.code, 'unavailable');
      } finally {
        database.connection.exec('ALTER TABLE debug_fault_steps RENAME TO learning_steps');
      }
    } finally {
      database.close();
    }
  } finally {
    await f.close();
  }
});
