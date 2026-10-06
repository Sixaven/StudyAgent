import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatModel, chatMessages } from '../../../src/infrastructure/models/chat-model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { ModelProtocolError, type ContextSnapshot } from '../../../src/agent/contracts.js';
import {
  withModelCall,
  type ModelRequestDiagnostic,
} from '../../../src/agent/context/diagnostics.js';
import {
  asProjectModel,
  createLangChainChatModel,
} from '../../../src/infrastructure/models/langchain/model.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import { callChatModel } from '../../../src/agent/chat/routing/router.js';
import { ChatExecutionError } from '../../../src/application/chat/contracts.js';
import { contextBudget } from '../../../src/agent/context/budget.js';

for (const engineName of ['manual', 'langchain'] as const) {
  function adapter(fetcher: typeof fetch, overrides = {}) {
    const config = { ...loadModelConfig(), ...overrides };
    const options = { environment: { [config.apiKeyEnv]: 'secret-not-for-logs' }, fetch: fetcher };
    if (engineName === 'manual') {
      const model = createChatModel(config, options);
      return { model, engine: createManualEngine(model) };
    }
    const model = createLangChainChatModel(config, options);
    return { model: asProjectModel(model), engine: createLangChainEngine(model) };
  }

  test(`${engineName}: final request guard covers native engine and chat, without network`, async () => {
    let requests = 0;
    const selected = adapter(
      async () => {
        requests += 1;
        throw new Error('must not send');
      },
      { contextTokens: 1540, maxOutputTokens: 512, protocolTokens: 1024 },
    );
    const records: ModelRequestDiagnostic[] = [];
    const result = await selected.engine.run(
      {
        taskId: 't',
        scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
        text: 'hi',
      },
      {
        tools: createToolRegistry([]),
        buildContext: createContextBuilder(),
        events: (event) => {
          if (event.type === 'model_request') {
            records.push(event.diagnostic);
          }
        },
      },
    );
    assert.equal(result.reason, 'context_overflow');
    assert.equal(requests, 0);
    assert.equal(records.find((item) => item.outcome === 'overflow')?.rejectionSource, 'local');
    // Selection accepts a low custom estimate; the actual output reservation at
    // the request boundary still makes this impossible (512 > remaining total).
    await assert.rejects(
      callChatModel(selected.model, context, new AbortController().signal, 1000, {
        totalTokens: 400,
        outputTokens: 0,
        protocolTokens: 0,
        estimate: () => 1,
      }),
      (error) => error instanceof ChatExecutionError && error.code === 'context_overflow',
    );
    assert.equal(requests, 0);
  });

  test(`${engineName}: known provider overflow stays classified, ordinary errors stay ordinary`, async () => {
    for (const [body, status, overflow] of [
      [
        JSON.stringify({ error: { code: 'context_length_exceeded', message: 'private-answer' } }),
        400,
        true,
      ],
      [JSON.stringify({ error: { type: 'context_window_exceeded' } }), 413, true],
      [
        JSON.stringify({ error: { code: 'invalid_parameter', message: 'private-answer' } }),
        400,
        false,
      ],
      ['private-answer', 413, false],
      ['x'.repeat(9000), 400, false],
    ] as const) {
      let requests = 0;
      const selected = adapter(async () => {
        requests += 1;
        return new Response(body, { status });
      });
      const records: ModelRequestDiagnostic[] = [];
      const result = await selected.engine.run(
        {
          taskId: 't',
          scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
          text: 'private-input',
        },
        {
          tools: createToolRegistry([]),
          buildContext: createContextBuilder(),
          events: (event) => {
            if (event.type === 'model_request') {
              records.push(event.diagnostic);
            }
          },
        },
      );
      assert.equal(result.reason, overflow ? 'context_overflow' : 'model_error');
      assert.equal(requests, 1);
      assert.ok(
        records.some(
          (item) =>
            item.outcome === (overflow ? 'overflow' : 'provider_error') &&
            item.rejectionSource === 'provider',
        ),
      );
      assert.doesNotMatch(
        JSON.stringify(records),
        /private-answer|private-input|secret-not-for-logs/,
      );
      await assert.rejects(
        callChatModel(selected.model, context, new AbortController().signal),
        (error) =>
          error instanceof ChatExecutionError &&
          error.code === (overflow ? 'context_overflow' : 'model_error'),
      );
    }
  });

  test(`${engineName}: final wire counts, usage-only tail and missing usage are observable`, async () => {
    for (const usage of [
      null,
      { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25, prompt_cache_hit_tokens: 10 },
    ]) {
      const records: ModelRequestDiagnostic[] = [];
      let wire: Record<string, unknown> = {};
      const selected = adapter(async (_url, init) => {
        wire = JSON.parse(String(init?.body));
        return new Response(
          frame({ role: 'assistant', content: 'done' }) +
            frame({}, 'stop') +
            (usage ? 'data: ' + JSON.stringify({ choices: [], usage }) + '\n\n' : '') +
            'data: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      });
      const budget = {
        totalTokens: 2000,
        outputTokens: 512,
        protocolTokens: 100,
        estimate: () => 7,
      };
      // Match the requested reservation to model max_tokens to isolate accounting.
      const configured = adapter(
        async (_url, init) => {
          wire = JSON.parse(String(init?.body));
          return new Response(
            frame({ role: 'assistant', content: 'done' }) +
              frame({}, 'stop') +
              (usage ? 'data: ' + JSON.stringify({ choices: [], usage }) + '\n\n' : '') +
              'data: [DONE]\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        },
        { maxOutputTokens: 512 },
      );
      await withModelCall({ budget, diagnostic: (record) => records.push(record) }, () =>
        configured.model(context, new AbortController().signal),
      );
      const checked = records.find((item) => item.outcome === 'checked')!;
      assert.equal(
        checked.budget.estimatedInput,
        contextBudget(budget).requestCost(
          wire.messages as unknown[],
          (wire.tools ?? []) as unknown[],
        ),
      );
      assert.equal(checked.budget.inputLimit, 1388);
      const reported = records.filter((item) => item.outcome === 'usage');
      assert.equal(reported.length, 1);
      assert.deepEqual(
        reported[0]!.usage,
        usage ? { inputTokens: 20, outputTokens: 5, totalTokens: 25 } : null,
      );
      assert.deepEqual(wire.stream_options, { include_usage: true });
      // Observers cannot interrupt parsing or cause another request.
      await withModelCall(
        {
          diagnostic: () => {
            throw new Error('logging failed');
          },
        },
        () => selected.model(context, new AbortController().signal),
      );
    }
  });
}

const context: ContextSnapshot = {
  system: 'Rules',
  messages: [{ role: 'user', text: '你好' }],
  tools: [],
};
function frame(delta: unknown, finish_reason: string | null = null): string {
  return 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n';
}
function response(text: string): Response {
  const bytes = Buffer.from(text);
  return new Response(
    new ReadableStream({
      start(controller) {
        // Split every UTF-8 character and SSE frame across network chunks.
        for (const byte of bytes) {
          controller.enqueue(new Uint8Array([byte]));
        }
        controller.close();
      },
    }),
  );
}
function modelWith(text: string) {
  const config = loadModelConfig();
  return createChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async () => response(text),
  });
}
test('streaming text decodes fragmented UTF-8 and forwards deltas', async () => {
  const deltas: string[] = [];
  const model = modelWith(frame({ content: '你好' }) + frame({}, 'stop') + 'data: [DONE]\r\n\r\n');
  const result = await model(context, new AbortController().signal, (value) => deltas.push(value));
  assert.deepEqual(result, { kind: 'final', text: '你好' });
  assert.equal(deltas.join(''), '你好');
});
test('tool arguments aggregate by index; no partial tool execution and ordered calls', async () => {
  const text =
    frame({
      tool_calls: [
        {
          index: 0,
          id: 'a',
          type: 'function',
          function: { name: 'search_evidence', arguments: '{"que' },
        },
        {
          index: 1,
          id: 'b',
          type: 'function',
          function: { name: 'read_history', arguments: '{"kind":' },
        },
      ],
    }) +
    frame(
      {
        tool_calls: [
          { index: 1, function: { arguments: '"sessions"}' } },
          { index: 0, function: { arguments: 'ry":"Agent"}' } },
        ],
      },
      'tool_calls',
    ) +
    'data: [DONE]\r\n\r\n';
  const result = await modelWith(text)(context, new AbortController().signal);
  assert.deepEqual(result, {
    kind: 'tools',
    calls: [
      { callId: 'a', name: 'search_evidence', arguments: { query: 'Agent' } },
      { callId: 'b', name: 'read_history', arguments: { kind: 'sessions' } },
    ],
  });
});
test('truncated stream, invalid tool JSON and truncated finish are protocol errors', async () => {
  const invalid = [
    frame({ content: 'partial' }),
    frame({ content: 'partial' }, 'length') + 'data: [DONE]\r\n\r\n',
    frame(
      { tool_calls: [{ index: 0, id: 'x', function: { name: 'save_step', arguments: '{' } }] },
      'tool_calls',
    ) + 'data: [DONE]\r\n\r\n',
  ];
  for (const text of invalid) {
    await assert.rejects(
      modelWith(text)(context, new AbortController().signal),
      ModelProtocolError,
    );
  }
});
test('one config file changes model, endpoint, credential variable, limits and thinking field', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-model-'));
  try {
    const path = join(directory, 'model.json');
    writeFileSync(
      path,
      JSON.stringify({
        ...loadModelConfig(),
        model: 'deepseek-v4.1-flash',
        baseUrl: 'https://provider.example/v1',
        apiKeyEnv: 'CUSTOM_MODEL_KEY',
        thinking: null,
        maxOutputTokens: 2000,
        contextTokens: 12000,
      }),
    );
    const config = loadModelConfig(path);
    let url = '';
    let body: Record<string, unknown> = {};
    let authorization: unknown;
    const model = createChatModel(config, {
      environment: { CUSTOM_MODEL_KEY: 'test-secret' },
      fetch: async (input, init) => {
        url = String(input);
        body = JSON.parse(String(init?.body));
        authorization = (init?.headers as Record<string, string>).Authorization;
        return response(frame({ content: 'ok' }, 'stop') + 'data: [DONE]\r\n\r\n');
      },
    });
    await model(context, new AbortController().signal);
    assert.equal(url, 'https://provider.example/v1/chat/completions');
    assert.equal(body.model, 'deepseek-v4.1-flash');
    assert.equal(body.max_tokens, 2000);
    assert.equal(Object.hasOwn(body, 'thinking'), false);
    assert.equal(authorization, 'Bearer test-secret');
    assert.throws(() => createChatModel(config, { environment: {} }), /CUSTOM_MODEL_KEY/);
    writeFileSync(path, JSON.stringify({ ...config, maxOutputTokens: config.contextTokens }));
    assert.throws(() => loadModelConfig(path), /budget/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('adapter converts task facts and paired tool messages without losing correlation', () => {
  const messages = chatMessages({
    ...context,
    facts: {
      scope: { userId: 'u', topicId: 't', sessionId: 's' },
      stateVersion: 1,
      data: { currentStep: 'q' },
    },
    messages: [
      {
        role: 'assistant',
        action: { kind: 'tools', calls: [{ callId: 'a', name: 'lookup', arguments: {} }] },
      },
      {
        role: 'tool',
        observation: {
          callId: 'a',
          toolName: 'lookup',
          round: 1,
          validation: 'passed',
          result: { status: 'success', data: { value: 1 } },
          elapsedMs: 1,
          inputSummary: '',
          outputSummary: '',
        },
      },
    ],
  }) as Record<string, unknown>[];
  assert.match(String(messages[1]?.content), /currentStep/);
  assert.equal(messages[3]?.tool_call_id, 'a');
});
test('HTTP errors omit provider body and abort reaches fetch', async () => {
  const config = loadModelConfig();
  const model = createChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test' },
    fetch: async () => new Response('secret-provider-error', { status: 401 }),
  });
  await assert.rejects(
    model(context, new AbortController().signal),
    (error) =>
      error instanceof Error && error.message.includes('401') && !error.message.includes('secret'),
  );
  const controller = new AbortController();
  const cancelled = createChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test' },
    fetch: async (_input, init) => {
      assert.ok(init?.signal);
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        controller.abort();
      });
    },
  });
  await assert.rejects(cancelled(context, controller.signal), /aborted/);
});

test('HTTP stream adapter and learning runner cooperate through a full tool loop', async () => {
  const { createLearningRunner } = await import('../../../src/agent/learning/learning-task.js');
  const { createLearningFake } = await import('../../../scripts/support/agent/learning-fake.js');
  const { demoEvidenceId } = await import('../../../fixtures/agent/scenarios.js');
  const config = loadModelConfig();
  const sequence = [
    { name: 'search_evidence', args: { query: 'Agent' } },
    {
      name: 'save_step',
      args: {
        kind: 'question',
        content: 'Who executes tools?',
        assessmentLevel: 1,
        evidenceIds: [demoEvidenceId],
      },
    },
  ];
  let requests = 0;
  const model = createChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (requests > 0) {
        assert.ok(body.messages.some((message: { role: string }) => message.role === 'tool'));
      }
      const next = sequence[requests++];
      if (!next) {
        return response(frame({ content: 'Saved question' }, 'stop') + 'data: [DONE]\r\n\r\n');
      }
      return response(
        frame(
          {
            tool_calls: [
              {
                index: 0,
                id: 'wire-' + requests,
                function: { name: next.name, arguments: JSON.stringify(next.args) },
              },
            ],
          },
          'tool_calls',
        ) + 'data: [DONE]\r\n\r\n',
      );
    },
  });
  const result = await createLearningRunner({ business: createLearningFake(), model }).run({
    action: 'start',
    userId: 'u',
    requestId: 'r',
    topic: 'Agent',
    availableMinutes: 20,
    goal: 'Learn',
  });
  assert.equal(result.task?.reason, 'completed');
  assert.equal(result.snapshot?.session.status, 'awaiting_answer');
  assert.equal(requests, 2);
});
