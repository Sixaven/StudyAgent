import assert from 'node:assert/strict';
import test from 'node:test';
import { contextBudget } from '../../../src/agent/context/budget.js';
import { createContextBuilder, ContextOverflow } from '../../../src/agent/runtime/context.js';
import type { ContextOptions } from '../../../src/agent/context/budget.js';
import type { RuntimeTaskState } from '../../../src/agent/contracts.js';

const counter = {
  identity: { profile: 'fixture', tokenizerRevision: '1', templateRevision: '1' },
  countText: (text: string) => text.length,
  countInput: () => 100,
};
const options = { totalTokens: 100, outputTokens: 0, protocolTokens: 0, counter };
const state: RuntimeTaskState = {
  input: {
    taskId: 't',
    text: '中文',
    scope: {
      userId: 'u',
      sessionId: 's',
      requestId: 'r',
      action: 'start',
    },
  },
  round: 1,
  terminationReason: null,
  messages: [{ role: 'user', text: '中文' }],
};

test('token counter controls exact boundary without byte overhead', () => {
  const context = createContextBuilder(options)(state, []);
  assert.equal(context.budget!.estimatedInput, 100);
  assert.equal(context.budget!.estimateUnit, 'tokens');
  assert.deepEqual(
    (context.budget as unknown as { tokenizer: unknown }).tokenizer,
    counter.identity,
  );
  assert.throws(
    () => createContextBuilder({ ...options, totalTokens: 99 })(state, []),
    ContextOverflow,
  );
});

test('counter and legacy estimator cannot compete; invalid count fails', () => {
  assert.throws(
    () => contextBudget({ ...options, estimate: () => 1 } as ContextOptions),
    /counter/,
  );
  assert.throws(
    () =>
      contextBudget({
        ...options,
        counter: {
          ...counter,
          countInput: () => NaN,
        },
      } as ContextOptions).requestCost([], []),
    /estimate|count/,
  );
});
