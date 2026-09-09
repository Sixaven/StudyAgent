import assert from 'node:assert/strict';
import test from 'node:test';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import type { AgentEngine } from '../../../src/agent/engines/contracts.js';
import { runTask } from '../../../src/agent/runtime/runtime.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import { createLearningRunner } from '../../../src/agent/learning/learning-task.js';
import { createAgent } from '../../../src/bootstrap/agent/create-agent.js';
import { createLearningAgent } from '../../../src/bootstrap/agent/learning-agent.js';
import { createDemoTool, createScriptedModel } from '../../../scripts/support/agent/agent-fakes.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { createLearningScript } from '../../../fixtures/agent/scenarios.js';
import type { TaskInput, ModelAction, Model } from '../../../src/agent/contracts.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: cancellation during delivery decision takes priority over success`, async () => {
    const controller = new AbortController();
    const scripted = createScriptedModel([
      {
        kind: 'tools',
        calls: [{ callId: 'a', name: 'lookup_concept', arguments: { topic: 'agent' } }],
      },
    ]);
    const result = await createScriptEngine(name, scripted.model).run(
      input,
      {
        tools: createToolRegistry([createDemoTool()]),
        buildContext: createContextBuilder(),
        afterToolReason() {
          controller.abort();
          return 'completed';
        },
      },
      controller.signal,
    );
    assert.equal(result.reason, 'cancelled');
    assert.equal(scripted.inputs.length, 1);
  });
  test(`${name}: delivery callback sees refreshed facts, skips failed tools and stops later calls`, async () => {
    let attempts = 0;
    let checks = 0;
    const scripted = createScriptedModel([
      {
        kind: 'tools',
        calls: [
          { callId: 'invalid', name: 'lookup_concept', arguments: {} },
          { callId: 'saved', name: 'lookup_concept', arguments: { topic: 'agent' } },
          { callId: 'skipped', name: 'lookup_concept', arguments: { topic: 'agent' } },
        ],
      },
    ]);
    const tool = createDemoTool();
    const result = await createScriptEngine(name, scripted.model).run(input, {
      tools: createToolRegistry([
        {
          ...tool,
          description: { ...tool.description, kind: 'write' },
          execute(args, context) {
            attempts += 1;
            return tool.execute(args, context);
          },
        },
      ]),
      buildContext: createContextBuilder(),
      limits: { maxRounds: 1 },
      refreshFacts: () => ({
        scope: { userId: 'u', sessionId: 's', topicId: 'agent' },
        stateVersion: 1,
        data: { delivered: true },
      }),
      afterToolReason(state) {
        checks += 1;
        assert.equal(state.facts?.stateVersion, 1);
        assert.equal(state.messages.filter((message) => message.role === 'tool').length, 2);
        return 'completed';
      },
    });
    assert.equal(result.reason, 'completed');
    assert.equal(result.text, null);
    assert.equal(attempts, 1);
    assert.equal(checks, 1);
    assert.equal(scripted.inputs.length, 1);
    assert.equal(result.state.messages.filter((message) => message.role === 'tool').length, 2);
  });
}

const input: TaskInput = {
  taskId: 'task',
  scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
  text: 'Learn agents',
};
const start = {
  action: 'start' as const,
  userId: 'u',
  requestId: 'start',
  topic: 'Agent',
  availableMinutes: 20,
  goal: 'Learn',
};

test('manual engine preserves runtime results, context inputs, final checks and cancellation', async () => {
  const actions: ModelAction[] = [
    {
      kind: 'tools',
      calls: [{ callId: 'a', name: 'lookup_concept', arguments: { topic: 'agent' } }],
    },
    { kind: 'final', text: 'done' },
  ];
  for (const cancelled of [false, true]) {
    const direct = createScriptedModel(actions);
    const wrapped = createScriptedModel(actions);
    const dependencies = {
      tools: createToolRegistry([createDemoTool()]),
      // Compare the adapter with identical estimates: runtime timings also affect
      // serialized context size, even when elapsedMs is removed from assertions.
      buildContext: createContextBuilder({
        estimate: (value) =>
          Buffer.byteLength(
            JSON.stringify(value, (key, item: unknown) => (key === 'elapsedMs' ? 0 : item)),
            'utf8',
          ),
      }),
      finalReason: () => 'incomplete' as const,
    };
    const controller = new AbortController();
    if (cancelled) {
      controller.abort();
    }
    const expected = await runTask(
      input,
      { ...dependencies, model: direct.model },
      controller.signal,
    );
    const engine = createManualEngine(wrapped.model);
    const actual = await engine.run(input, dependencies, controller.signal);
    assert.equal(engine.model, wrapped.model);
    // 工具耗时来自真实时钟；比较行为和输入时忽略这一观测值。
    const withoutTiming = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value, (key, item: unknown) => (key === 'elapsedMs' ? 0 : item)));
    assert.deepEqual(withoutTiming(actual), withoutTiming(expected));
    assert.deepEqual(withoutTiming(wrapped.inputs), withoutTiming(direct.inputs));
    assert.equal(actual.reason, cancelled ? 'cancelled' : 'incomplete');
  }
});

test('explicit engine is called by basic and both learning entry points', async () => {
  let executions = 0;
  const unusedModel: Model = async () => {
    throw new Error('Must not enter manual loop');
  };
  const engine: AgentEngine = {
    name: 'langchain', // 替身只验证注入；不宣称已实现生产 LangChain 引擎。
    model: unusedModel,
    async run(task, dependencies, signal) {
      executions += 1;
      assert.ok(dependencies.tools);
      assert.ok(dependencies.buildContext);
      if (task.taskId !== 'task') {
        assert.ok(signal);
        assert.equal(
          dependencies.finalReason?.({
            input: task,
            round: 0,
            messages: [],
            terminationReason: null,
          }),
          'incomplete',
        );
      }
      return {
        taskId: task.taskId,
        reason: 'round_limit',
        text: null,
        state: { input: task, round: 0, messages: [], terminationReason: 'round_limit' },
      };
    },
  };
  assert.equal(
    (await createAgent({ engine, tools: createToolRegistry([]) }).run(input)).reason,
    'round_limit',
  );
  const runner = createLearningRunner({ business: createLearningFake(), engine });
  assert.equal((await runner.run(start)).task?.reason, 'round_limit');
  const bootstrapped = createLearningAgent(createLearningFake(), { engine });
  assert.equal((await bootstrapped.run(start)).task?.reason, 'round_limit');
  assert.equal(executions, 3);
});

test('manual injection still saves learning work and repeated answer does not call the engine', async () => {
  const manual = createManualEngine(createLearningScript());
  let executions = 0;
  const engine: AgentEngine = {
    ...manual,
    run(...args) {
      executions += 1;
      return manual.run(...args);
    },
  };
  const runner = createLearningRunner({ business: createLearningFake(), engine });
  const first = await runner.run(start);
  assert.equal(first.task?.reason, 'completed');
  assert.equal(first.snapshot?.session.status, 'awaiting_answer');
  const answer = {
    action: 'submit_answer' as const,
    userId: 'u',
    requestId: 'answer',
    sessionId: first.snapshot!.session.id,
    stepId: first.snapshot!.currentStep!.id,
    answer: 'Runtime',
  };
  const result = await runner.run(answer);
  assert.equal(result.task?.reason, 'completed');
  assert.equal(result.snapshot?.session.status, 'completed');
  assert.equal((await runner.run({ ...answer, requestId: 'replay' })).status, 'display');
  assert.equal(executions, 2);
});
