import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatModel, chatMessages } from '../../../src/infrastructure/models/chat-model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { ModelProtocolError, type ContextSnapshot } from '../../../src/agent/contracts.js';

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
        model: 'compatible-model',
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
    assert.equal(body.model, 'compatible-model');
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
