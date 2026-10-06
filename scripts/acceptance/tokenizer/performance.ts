import { performance } from 'node:perf_hooks';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import type { RuntimeTaskState } from '../../../src/agent/contracts.js';

const heapBefore = process.memoryUsage().heapUsed;
const started = performance.now();
const context = configuredContext(loadModelConfig());
const initializationMs = performance.now() - started;
const counter = context.counter!;
const text = '中文🙂 Agent tools\nconst a = { value: 1 };\n'.repeat(1000);
const input = { messages: [{ role: 'user', content: text }], tools: [] };
const coldStarted = performance.now();
const tokens = counter.countInput(input);
const coldMs = performance.now() - coldStarted;
const warmStarted = performance.now();
for (let index = 0; index < 10; index += 1) {
  if (counter.countInput(input) !== tokens) {
    throw new Error('Repeated token count differs');
  }
}
const warmAverageMs = (performance.now() - warmStarted) / 10;
let inputCountCalls = 0;
let textCountCalls = 0;
const measured = {
  ...counter,
  countInput(value: Parameters<typeof counter.countInput>[0]) {
    inputCountCalls += 1;
    return counter.countInput(value);
  },
  countText(value: string) {
    textCountCalls += 1;
    return counter.countText(value);
  },
};
const evidence = Array.from({ length: 30 }, (_, index) => ({
  evidenceId: String(index),
  text: text.slice(0, 1600),
}));
const state: RuntimeTaskState = {
  input: {
    taskId: 'perf',
    text: 'Learn Agent',
    scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
  },
  round: 2,
  terminationReason: null,
  messages: [
    { role: 'user', text: 'Learn Agent' },
    {
      role: 'assistant',
      action: {
        kind: 'tools',
        calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
      },
    },
    {
      role: 'tool',
      observation: {
        callId: 'search',
        toolName: 'search_evidence',
        round: 1,
        validation: 'passed',
        result: { status: 'success', data: { status: 'found', evidence } },
        elapsedMs: 0,
        inputSummary: '',
        outputSummary: '',
      },
    },
  ],
};
const selectionStarted = performance.now();
const selected = createContextBuilder({ ...context, counter: measured })(state, []);
console.log(
  JSON.stringify(
    {
      profile: counter.identity,
      inputBytes: Buffer.byteLength(text),
      tokens,
      initializationMs,
      coldMs,
      warmAverageMs,
      selectionMs: performance.now() - selectionStarted,
      inputCountCalls,
      textCountCalls,
      evidenceSelected: selected.budget?.evidenceSelection?.[0]?.selected.length,
      heapGrowthBytes: process.memoryUsage().heapUsed - heapBefore,
      requestCache: 'none',
    },
    null,
    2,
  ),
);
