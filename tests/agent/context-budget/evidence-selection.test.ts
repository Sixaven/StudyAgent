import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonValue } from '../../../src/business/shared/contracts.js';
import type { RuntimeTaskState, TaskMessage } from '../../../src/agent/contracts.js';
import { createContextBuilder, ContextOverflow } from '../../../src/agent/runtime/context.js';
import { evidenceItems } from '../../../src/agent/context/evidence-selection.js';
import { createTokenCounter } from '../../../src/infrastructure/models/tokenizer/counter.js';

function state(results: JsonValue[][]): RuntimeTaskState {
  const calls = results.map((_, index) => ({
    callId: String(index),
    name: 'search_evidence',
    arguments: { query: 'Agent tools' },
  }));
  const messages: TaskMessage[] = [
    { role: 'user', text: 'Learn Agent' },
    { role: 'assistant', action: { kind: 'tools', calls } },
    ...results.map(
      (evidence, index): TaskMessage => ({
        role: 'tool',
        observation: {
          callId: String(index),
          toolName: 'search_evidence',
          round: 1,
          validation: 'passed',
          result: { status: 'success', data: { status: 'found', evidence } },
          elapsedMs: 0,
          inputSummary: '',
          outputSummary: '',
        },
      }),
    ),
  ];
  return {
    input: {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
      text: 'Learn Agent',
    },
    round: 2,
    terminationReason: null,
    messages,
  };
}

const small = { evidenceId: 'small', text: '完整证据🙂', location: { start: 0, end: 5 } };
const huge = {
  evidenceId: 'huge',
  text: '```ts\n' + 'Agent tool execution\n'.repeat(1200) + '```',
};

test('token evidence selection preserves complete items and rejects required overflow', () => {
  const counter = createTokenCounter('assets/tokenizers/deepseek', 'deepseek-v4-flash');
  const options = { counter, totalTokens: 600, outputTokens: 0, protocolTokens: 0 };
  const raw = state([[huge, small]]);
  const before = structuredClone(raw);
  const context = createContextBuilder(options)(raw, []);
  assert.equal(context.budget!.estimateUnit, 'tokens');
  assert.deepEqual(evidenceItems(context.messages[2]!), [small]);
  assert.deepEqual(raw, before);
  const allLarge = createContextBuilder(options)(state([[huge]]), []);
  assert.match(JSON.stringify(allLarge.messages[2]), /evidence_budget_exceeded/);
  const required = {
    ...raw.input,
    fragments: [{ id: 'original', source: 'evidence' as const, required: true, data: huge }],
  };
  assert.throws(
    () => createContextBuilder(options)({ ...raw, input: required }, []),
    ContextOverflow,
  );
});

test('skips oversized first evidence, preserves exact text/location and raw observations', () => {
  const raw = state([[huge, small]]);
  const before = structuredClone(raw);
  const context = createContextBuilder()(raw, []);
  assert.deepEqual(evidenceItems(context.messages[2]!), [small]);
  assert.deepEqual(raw, before);
  assert.equal(context.messages.length, 3);
  assert.equal(context.budget?.inputLimit, 11264);
  assert.equal(context.budget?.estimatorKind, 'utf8_bytes_conservative');
  assert.deepEqual(context.budget?.evidenceSelection?.[0]?.skipped, [
    { id: 'huge', reason: 'item_too_large' },
  ]);
});

test('multiple search results share budget while every call keeps its observation', () => {
  const context = createContextBuilder()(
    state([
      [{ ...small, text: 'a'.repeat(6000) }],
      [{ ...small, evidenceId: 'second', text: 'b'.repeat(6000) }],
    ]),
    [],
  );
  assert.equal(context.messages.length, 4);
  assert.ok(context.budget!.estimatedInput <= 11264);
  assert.equal(evidenceItems(context.messages[2]!)?.length, 1);
  assert.equal(evidenceItems(context.messages[3]!)?.length, 0);
  assert.match(JSON.stringify(context.messages[3]), /evidence_budget_exceeded/);
});

test('all-too-large is distinct from no_evidence, while empty query results are unchanged', () => {
  const context = createContextBuilder()(state([[huge]]), []);
  assert.match(JSON.stringify(context.messages[2]), /evidence_budget_exceeded/);
  const empty = state([[]]);
  assert.deepEqual(createContextBuilder()(empty, []).messages, empty.messages);
});

test('required original evidence overflow carries safe cost diagnostics', () => {
  const raw = state([[small]]);
  const input = {
    ...raw.input,
    fragments: [{ id: 'original', source: 'evidence' as const, required: true, data: huge }],
  };
  assert.throws(
    () => createContextBuilder()({ ...raw, input }, []),
    (error: unknown) => {
      assert.ok(error instanceof ContextOverflow);
      assert.ok(error.budget!.estimatedInput > error.budget!.inputLimit);
      assert.ok(error.budget!.retained.includes('original'));
      assert.doesNotMatch(JSON.stringify(error.budget), /Agent tool execution/);
      return true;
    },
  );
});

test('three individually fitting items are reduced to ranked complete evidence', () => {
  const items = ['first', 'second', 'third'].map((evidenceId) => ({
    evidenceId,
    text: 'a'.repeat(4500),
  }));
  const context = createContextBuilder()(state([items]), []);
  assert.deepEqual(context.budget!.evidenceSelection![0]!.selected, ['first', 'second']);
  assert.deepEqual(context.budget!.evidenceSelection![0]!.skipped, [
    { id: 'third', reason: 'total_budget' },
  ]);
});

test('exact input boundary and injected estimator use the same complete-input cost', () => {
  const raw = state([[small]]);
  const inputLimit = createContextBuilder()(raw, []).budget!.estimatedInput;
  const exact = createContextBuilder({
    totalTokens: inputLimit,
    outputTokens: 0,
    protocolTokens: 0,
  })(raw, []);
  assert.deepEqual(evidenceItems(exact.messages[2]!), [small]);
  const injected = createContextBuilder({
    totalTokens: 356,
    outputTokens: 0,
    protocolTokens: 0,
    estimate: () => 100,
  })(raw, []);
  assert.equal(injected.budget!.estimatedInput, 356);
  assert.equal(injected.budget!.estimatorKind, 'injected');
});
