import assert from 'node:assert/strict';
import test from 'node:test';
import { AIMessage } from '@langchain/core/messages';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextBudget, modelMessages, modelTools } from '../../../src/agent/context/budget.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { chatModelContext } from '../../../src/agent/chat/routing/context.js';
import { callChatModel, routeChat, routingTopics } from '../../../src/agent/chat/routing/router.js';
import { chatMessages } from '../../../src/infrastructure/models/chat-model.js';
import { langchainMessages } from '../../../src/infrastructure/models/langchain/messages.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import type { ContextSnapshot, RuntimeTaskState } from '../../../src/agent/contracts.js';

const context: ContextSnapshot = {
  system: 'system 中文',
  messages: [
    { role: 'user', text: 'Explain 工具🙂: const x = {"a": 1};' },
    {
      role: 'assistant',
      action: {
        kind: 'tools',
        calls: [{ callId: 'c', name: 'lookup', arguments: { query: '中文 \"code\"' } }],
      },
    },
    {
      role: 'tool',
      observation: {
        callId: 'c',
        toolName: 'lookup',
        round: 1,
        validation: 'passed',
        result: { status: 'success', data: { text: 'result' } },
        elapsedMs: 999,
        inputSummary: 'private-input',
        outputSummary: 'private-output',
      },
    },
  ],
  tools: [
    { name: 'lookup', description: 'find 资料', kind: 'read', parameters: { type: 'object' } },
  ],
  facts: {
    scope: { userId: 'u', topicId: 'topic', sessionId: 's' },
    stateVersion: 1,
    data: { content: 'facts' },
  },
  fragments: [{ id: 'e', source: 'evidence', data: { text: 'quoted' } }],
};

test('counts the shared visible payload, includes tools and ignores observation/report metadata', () => {
  const budget = contextBudget();
  const wire = { messages: chatMessages(context), tools: modelTools(context) };
  assert.equal(
    budget.cost(context),
    Buffer.byteLength(JSON.stringify(wire), 'utf8') + wire.messages.length * 64,
  );
  assert.doesNotMatch(JSON.stringify(wire), /private-input|private-output|elapsedMs|estimatorKind/);
  const reported = { ...context, budget: budget.report(context, 100000) };
  assert.equal(budget.cost(reported), budget.cost(context));
  assert.ok(budget.cost(context) > budget.cost({ ...context, tools: [] }));
  const framework = langchainMessages(context);
  const canonical = modelMessages(context);
  assert.deepEqual(
    framework.map((m) => m.content),
    canonical.map((m) => m.content ?? ''),
  );
  const assistant = framework[3]!;
  assert.ok(AIMessage.isInstance(assistant));
  assert.deepEqual(
    assistant.tool_calls?.map((call) => ({ id: call.id, name: call.name, args: call.args })),
    canonical[3]!.tool_calls!.map((call) => ({
      id: call.id,
      name: call.function.name,
      args: JSON.parse(call.function.arguments),
    })),
  );
});

test('learning and chat use the same estimator, protocol reserve and exact boundary', async () => {
  const options = {
    totalTokens: 1028,
    outputTokens: 300,
    protocolTokens: 100,
    estimate: () => 500,
    system: 'system',
  };
  const state: RuntimeTaskState = {
    input: {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
      text: 'x',
    },
    round: 1,
    terminationReason: null,
    messages: [{ role: 'user', text: 'x' }],
  };
  const learning = createContextBuilder(options)(state, []);
  const chat = chatModelContext(
    'system',
    { text: 'x', current: null, pending: null, history: [], historyTruncated: false },
    options,
  );
  assert.equal(learning.budget?.estimatedInput, 628);
  assert.equal(chat.budget?.estimatedInput, 628);
  assert.equal(chat.budget?.inputLimit, 628);
  assert.equal(chat.budget?.reservedProtocol, 100);
  assert.equal(chat.budget?.estimateUnit, 'estimator_units');
  let calls = 0;
  const model = async () => {
    calls += 1;
    return { kind: 'final' as const, text: 'done' };
  };
  await callChatModel(model, chat, new AbortController().signal, 1000, options);
  await assert.rejects(
    callChatModel(model, chat, new AbortController().signal, 1000, {
      ...options,
      protocolTokens: 101,
    }),
    { code: 'context_overflow' },
  );
  assert.equal(calls, 1);
  assert.throws(
    () => contextBudget({ totalTokens: 100, outputTokens: 100, protocolTokens: 0 }),
    /No input/,
  );
  assert.throws(() => contextBudget({ protocolTokens: -1 }), /Invalid/);
  assert.throws(() => contextBudget({ estimate: () => NaN }).cost(context), /Invalid token/);
});

test('routing candidate selection and route invocation use the injected estimator', async () => {
  const options = { totalTokens: 1000, outputTokens: 0, protocolTokens: 0, estimate: () => 50 };
  const candidates = routingTopics(
    {
      topics: [{ id: 'x', name: 'long'.repeat(2000), aliases: [], parentId: null }],
      nextAfterId: null,
    },
    options,
  );
  assert.equal(candidates.topics.length, 1);
  const result = await routeChat(
    async () => ({ kind: 'final', text: '{"action":"clarify"}' }),
    'x',
    null,
    new AbortController().signal,
    1000,
    options,
    candidates,
  );
  assert.equal(result.action, 'clarify');
});

test('config validates explicit protocol reserve while retaining default compatibility', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-budget-config-'));
  const file = join(directory, 'config.json');
  try {
    const config = {
      ...loadModelConfig(),
      contextTokens: 5000,
      maxOutputTokens: 4096,
      protocolTokens: 500,
    };
    writeFileSync(file, JSON.stringify(config));
    assert.equal(loadModelConfig(file).protocolTokens, 500);
    writeFileSync(file, JSON.stringify({ ...config, protocolTokens: 904 }));
    assert.throws(() => loadModelConfig(file), /No input/);
    writeFileSync(file, JSON.stringify({ ...config, protocolTokens: null }));
    assert.throws(() => loadModelConfig(file), /protocolTokens/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
