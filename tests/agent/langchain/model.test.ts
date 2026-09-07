import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLangChainChatModel,
  asProjectModel,
} from '../../../src/infrastructure/models/langchain/model.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import { createDemoTool } from '../../../scripts/support/agent/agent-fakes.js';
import type { ContextSnapshot } from '../../../src/agent/contracts.js';

const config = loadModelConfig();
const context: ContextSnapshot = {
  system: 'system',
  messages: [{ role: 'user', text: 'hi' }],
  tools: [],
};
function stream(deltas: unknown[], finish: string | null = 'stop') {
  const chunks = deltas.map((delta) => ({
    choices: [{ index: 0, delta, finish_reason: null as string | null }],
  }));
  if (finish) {
    chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
  }
  return new Response(
    chunks
      .map(
        (chunk) =>
          'data: ' +
          JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: 'mock', ...chunk }) +
          '\n\n',
      )
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}
test('provider adapter maps config, messages, live deltas and has no credential fallback', async () => {
  assert.throws(
    () => createLangChainChatModel(config, { environment: {} }),
    /Missing model credential/,
  );
  let body: Record<string, unknown> = {};
  let url = '';
  const model = createLangChainChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async (target, init) => {
      url = String(target);
      body = JSON.parse(String(init?.body));
      return stream([{ role: 'assistant', content: 'hel' }, { content: 'lo' }]);
    },
  });
  const deltas: string[] = [];
  const result = await asProjectModel(model)(context, new AbortController().signal, (text) =>
    deltas.push(text),
  );
  assert.deepEqual(result, { kind: 'final', text: 'hello' });
  assert.equal(deltas.join(''), 'hello');
  assert.equal(url, config.baseUrl.replace(/\/$/, '') + '/chat/completions');
  assert.equal(body.model, config.model);
  assert.equal(body.temperature, config.temperature);
  assert.equal(body.max_tokens, config.maxOutputTokens);
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'hi' },
  ]);
});

test('split tool arguments aggregate once; incomplete/truncated JSON cannot execute', async () => {
  const deltas = [
    {
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'a',
          type: 'function',
          function: { name: 'lookup_concept', arguments: '{"topic":' },
        },
      ],
    },
    { tool_calls: [{ index: 0, function: { arguments: '"Agent"}' } }] },
  ];
  for (const finish of ['tool_calls', 'length', null]) {
    const model = createLangChainChatModel(config, {
      environment: { [config.apiKeyEnv]: 'test-only' },
      fetch: async () => stream(deltas, finish),
    });
    if (finish === 'tool_calls') {
      const action = await asProjectModel(model)(context, new AbortController().signal);
      assert.deepEqual(action, {
        kind: 'tools',
        calls: [{ callId: 'a', name: 'lookup_concept', arguments: { topic: 'Agent' } }],
      });
    } else {
      const result = await createLangChainEngine(model).run(
        {
          taskId: 't',
          scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
          text: 'hi',
        },
        { tools: createToolRegistry([createDemoTool()]), buildContext: createContextBuilder() },
      );
      assert.equal(result.reason, 'model_protocol_error');
      assert.equal(result.state.messages.filter((m) => m.role === 'tool').length, 0);
    }
  }
});

test('HTTP failure makes one request and cancellation reaches fetch', async () => {
  let attempts = 0;
  const model = createLangChainChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async () => {
      attempts += 1;
      return new Response('{}', { status: 503 });
    },
  });
  await assert.rejects(asProjectModel(model)(context, new AbortController().signal));
  assert.equal(attempts, 1);
  const controller = new AbortController();
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let observed: AbortSignal | null | undefined;
  const waiting = createLangChainChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async (_url, options) => {
      observed = options?.signal;
      entered();
      return new Promise((_resolve, reject) => {
        observed?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
  });
  const pending = asProjectModel(waiting)(context, controller.signal);
  const rejected = assert.rejects(pending);
  await ready;
  controller.abort();
  await rejected;
  assert.equal(observed?.aborted, true);
});

test('engine emits model text during the stream, then one final event', async () => {
  let release!: () => void;
  const events: string[] = [];
  const encoder = new TextEncoder();
  const response = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}\n\n',
        ),
      );
      release = () => {
        controller.enqueue(
          encoder.encode(
            'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          ),
        );
        controller.close();
      };
    },
  });
  const model = createLangChainChatModel(config, {
    environment: { [config.apiKeyEnv]: 'test-only' },
    fetch: async () => new Response(response, { headers: { 'Content-Type': 'text/event-stream' } }),
  });
  const result = await createLangChainEngine(model).run(
    {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
      text: 'hi',
    },
    {
      tools: createToolRegistry([]),
      buildContext: createContextBuilder(),
      limits: { modelTimeoutMs: 2000 },
      events(event) {
        events.push(event.type);
        if (event.type === 'model_delta') {
          release();
        }
      },
    },
  );
  assert.equal(result.reason, 'completed');
  assert.equal(result.text, 'hello');
  assert.ok(events.indexOf('model_delta') < events.indexOf('task_finished'));
  assert.equal(events.filter((event) => event === 'task_finished').length, 1);
});
