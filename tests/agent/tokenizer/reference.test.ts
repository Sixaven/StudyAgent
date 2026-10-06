import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createTokenCounter } from '../../../src/infrastructure/models/tokenizer/counter.js';

test('local tokenizer matches independent Rust reference ids', async () => {
  const counter = createTokenCounter('assets/tokenizers/deepseek', 'deepseek-v4-flash');
  const fixture = JSON.parse(readFileSync('fixtures/agent/tokenizer/reference.json', 'utf8'));
  for (const sample of fixture.samples) {
    assert.deepEqual(counter.encodeText(sample.text), sample.ids, sample.name);
  }
  for (const sample of fixture.requests) {
    assert.equal(counter.countInput(sample.input), sample.tokens, sample.name);
    assert.equal(counter.identity.templateRevision, sample.templateRevision);
  }
  assert.equal(counter.identity.profile, 'deepseek-v41-text');
});

test('full counting includes tools and results and rejects nontext input', async () => {
  const counter = createTokenCounter('assets/tokenizers/deepseek', 'deepseek-v4-flash');
  const messages = [{ role: 'user', content: '解释 Agent' }];
  const tools = [
    {
      type: 'function',
      function: {
        name: 'lookup',
        description: '查找资料',
        parameters: { type: 'object' },
      },
    },
  ];
  const plain = counter.countInput({ messages, tools: [] });
  assert.ok(counter.countInput({ messages, tools }) > plain);
  assert.ok(
    counter.countInput({
      messages: [...messages, { role: 'tool', tool_call_id: 'c', content: '完整检索结果' }],
      tools,
    }) > plain,
  );
  assert.throws(
    () => counter.countInput({ messages: [{ role: 'user', content: [] }], tools }),
    /text-only/,
  );
});
