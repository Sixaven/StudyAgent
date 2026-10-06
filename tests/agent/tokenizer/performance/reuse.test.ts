import assert from 'node:assert/strict';
import test from 'node:test';
import { configuredTokenCounter } from '../../../../src/infrastructure/models/tokenizer/counter.js';
import { loadModelConfig } from '../../../../src/infrastructure/models/model-config.js';
import { createContextBuilder } from '../../../../src/agent/runtime/context.js';
import { createManualEngine } from '../../../../src/agent/engines/manual.js';
import { createToolRegistry } from '../../../../src/agent/tools/tools.js';

test('resource reuse keeps repeated long input counts stable without a request cache', () => {
  const config = loadModelConfig();
  const counter = configuredTokenCounter(config)!;
  assert.equal(counter, configuredTokenCounter({ ...config }));
  const text = '中文🙂 Agent tools\nconst a = { value: 1 };\n'.repeat(1000);
  const input = { messages: [{ role: 'user', content: text }], tools: [] };
  const expected = counter.countInput(input);
  assert.ok(expected > 5000);
  for (let index = 0; index < 6; index += 1) {
    assert.equal(counter.countInput(input), expected);
  }
});

test('cancellation during synchronous counting is checked before the model', async () => {
  const counter = configuredTokenCounter(loadModelConfig())!;
  const controller = new AbortController();
  let calls = 0;
  const cancelling = {
    ...counter,
    countInput(input: Parameters<typeof counter.countInput>[0]) {
      controller.abort();
      return counter.countInput(input);
    },
  };
  const result = await createManualEngine(async () => {
    calls += 1;
    return { kind: 'final', text: 'unexpected' };
  }).run(
    {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
      text: 'hello',
    },
    { tools: createToolRegistry([]), buildContext: createContextBuilder({ counter: cancelling }) },
    controller.signal,
  );
  assert.equal(result.reason, 'cancelled');
  assert.equal(calls, 0);
});
