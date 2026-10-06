import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { LearningScriptModel } from '../../../fixtures/agent/langchain/script.js';
import { checkRequest } from '../../../src/infrastructure/models/request-context.js';
import { contextBudget } from '../../../src/agent/context/budget.js';
import { createTokenCounter } from '../../../src/infrastructure/models/tokenizer/counter.js';
import { withModelCall } from '../../../src/agent/context/diagnostics.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import { callChatModel } from '../../../src/agent/chat/routing/router.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createDemoTool } from '../../../scripts/support/agent/agent-fakes.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import type { ContextBudgetReport } from '../../../src/agent/contracts.js';
import {
  createLangChainChatModel,
  asProjectModel,
} from '../../../src/infrastructure/models/langchain/model.js';

test('both configured engines initialize and reuse local token counting in script mode', () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-token-engine-'));
  try {
    const counters = [];
    for (const engine of ['manual', 'langchain']) {
      const runtimePath = join(directory, 'runtime.json');
      writeFileSync(runtimePath, JSON.stringify({ engine }));
      const selected = createConfiguredEngine({
        runtimePath,
        mode: 'script',
        scripts: {
          manual: createChatScript,
          langchain: () => new LearningScriptModel(createChatScript()),
        },
      });
      const report = contextBudget(selected.context).report(
        { system: '', messages: [], tools: [] },
        3,
      );
      assert.equal(report.estimateUnit, 'tokens');
      assert.equal(report.tokenizer?.profile, 'deepseek-v41-text');
      counters.push((selected.context as { counter?: unknown }).counter);
    }
    assert.ok(counters[0]);
    assert.equal(counters[0], counters[1]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('configuration requires tokenizer and resource failure precedes script creation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-token-config-'));
  const configPath = join(directory, 'model.json');
  try {
    const config = { ...loadModelConfig() } as Record<string, unknown>;
    delete config.tokenizer;
    writeFileSync(configPath, JSON.stringify(config));
    assert.throws(() => loadModelConfig(configPath), /tokenizer/);
    writeFileSync(
      configPath,
      JSON.stringify({
        ...config,
        tokenizer: { profile: 'deepseek-v41-text', directory: join(directory, 'missing') },
      }),
    );
    let creates = 0;
    assert.throws(() =>
      createConfiguredEngine({
        configPath,
        mode: 'script',
        scripts: {
          manual: () => {
            creates += 1;
            return createChatScript();
          },
          langchain: () => {
            creates += 1;
            return new LearningScriptModel(createChatScript());
          },
        },
      }),
    );
    assert.equal(creates, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('final request has token default without scope and honors larger sent output', () => {
  const config = loadModelConfig();
  const input = { messages: [{ role: 'user', content: '我想学习 Agent tools' }], tools: [] };
  const counter = createTokenCounter('assets/tokenizers/deepseek', config.model);
  const report = checkRequest(config, input);
  assert.equal(report.estimateUnit, 'tokens');
  assert.equal(report.estimatedInput, counter.countInput(input));
  assert.equal(report.components?.messageOverhead, 0);
  assert.throws(() => checkRequest(config, { ...input, tools: {} }), /tools/);
  assert.throws(
    () => checkRequest(config, { ...input, response_format: { type: 'json_schema' } }),
    /field/,
  );
  assert.throws(() => checkRequest(config, { ...input, max_tokens: NaN }), /output/);
  const context = { totalTokens: 200, outputTokens: 10, protocolTokens: 0, counter };
  assert.throws(
    () =>
      withModelCall({ budget: context }, () => checkRequest(config, { ...input, max_tokens: 200 })),
    /context/i,
  );
  const mismatched = { ...counter, identity: { ...counter.identity, profile: 'other' } };
  assert.throws(
    () =>
      withModelCall({ budget: { ...context, counter: mismatched } }, () =>
        checkRequest(config, input),
      ),
    /identity|profile/,
  );
  const failing = {
    ...counter,
    countInput: () => {
      throw new Error('count failed');
    },
  };
  assert.throws(
    () =>
      withModelCall({ budget: { ...context, counter: failing } }, () =>
        checkRequest(config, input),
      ),
    /count failed/,
  );
});

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: route, learning tool round and follow-up count the exact submitted visible fields`, async () => {
    const config = loadModelConfig();
    const context = configuredContext(config);
    const requests: Record<string, unknown>[] = [];
    const reports: ContextBudgetReport[] = [];
    const response = (delta: unknown, finish: string) =>
      new Response(
        'data: ' +
          JSON.stringify({
            id: 'fixture-' + requests.length,
            object: 'chat.completion.chunk',
            created: 0,
            model: config.model,
            choices: [
              { index: 0, delta: { role: 'assistant', ...(delta as object) }, finish_reason: null },
            ],
          }) +
          '\n\ndata: ' +
          JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }) +
          '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    let learning = false;
    let learningRound = 0;
    const options = {
      environment: { [config.apiKeyEnv]: 'fixture' },
      fetch: (async (_target, init) => {
        requests.push(JSON.parse(String(init?.body)));
        if (learning && ++learningRound === 1) {
          return response(
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'lookup',
                  type: 'function',
                  function: { name: 'lookup_concept', arguments: '{"topic":"agent"}' },
                },
              ],
            },
            'tool_calls',
          );
        }
        return response({ content: 'done' }, 'stop');
      }) as typeof fetch,
    };
    const native = name === 'langchain' ? createLangChainChatModel(config, options) : null;
    const model = native ? asProjectModel(native) : createChatModel(config, options);
    for (const system of ['CHAT_ROUTER', 'CHAT_FOLLOW_UP']) {
      await callChatModel(
        model,
        { system, messages: [{ role: 'user', text: '学习中文🙂' }], tools: [] },
        new AbortController().signal,
        1000,
        context,
        (_budget, _overflow, record) => {
          if (record?.outcome === 'checked') {
            reports.push(record.budget);
          }
        },
      );
    }
    learning = true;
    const engine = native ? createLangChainEngine(native) : createManualEngine(model);
    const result = await engine.run(
      {
        taskId: 't',
        scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
        text: '学习工具',
      },
      {
        tools: createToolRegistry([createDemoTool()]),
        buildContext: createContextBuilder(context),
        modelBudget: context,
        events: (event) => {
          if (event.type === 'model_request' && event.diagnostic.outcome === 'checked') {
            reports.push(event.diagnostic.budget);
          }
        },
      },
    );
    assert.equal(result.reason, 'completed');
    assert.equal(requests.length, 4);
    assert.equal(reports.length, 4);
    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index]!;
      const report = reports[index]!;
      assert.equal(report.estimateUnit, 'tokens');
      assert.deepEqual(report.tokenizer, context.counter!.identity);
      assert.equal(
        report.estimatedInput,
        context.counter!.countInput({
          messages: request.messages as unknown[],
          tools: (request.tools ?? []) as unknown[],
        }),
      );
    }
    assert.match(JSON.stringify(requests[3]), /tool_calls|tool_call_id/);
    assert.ok(reports[3]!.estimatedInput > reports[2]!.estimatedInput);
  });
  test(`${name}: no-scope final request overflow never invokes fetch`, async () => {
    const config = {
      ...loadModelConfig(),
      contextTokens: 1030,
      maxOutputTokens: 1,
      protocolTokens: 1024,
    };
    let sends = 0;
    const options = {
      environment: { [config.apiKeyEnv]: 'fixture' },
      fetch: (async () => {
        sends += 1;
        throw new Error('unexpected fetch');
      }) as typeof fetch,
    };
    const model =
      name === 'manual'
        ? createChatModel(config, options)
        : asProjectModel(createLangChainChatModel(config, options));
    await assert.rejects(() =>
      model(
        { system: '中文', messages: [{ role: 'user', text: '学习' }], tools: [] },
        new AbortController().signal,
      ),
    );
    assert.equal(sends, 0);
  });
}
