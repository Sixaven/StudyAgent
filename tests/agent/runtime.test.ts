import assert from 'node:assert/strict';
import test from 'node:test';
import { BusinessError } from '../../src/business/shared/contracts.js';
import { createAgent } from '../../src/bootstrap/agent/create-agent.js';
import { createToolRegistry, type ToolDefinition } from '../../src/agent/tools/tools.js';
import { createDemoTool, createScriptedModel } from '../../scripts/support/agent/agent-fakes.js';
import type { AgentEvent, TaskInput, ModelAction } from '../../src/agent/contracts.js';

const input: TaskInput = {
  taskId: 'task',
  scope: { userId: 'user', sessionId: 'session', requestId: 'request', action: 'start' },
  text: 'Learn agents',
};
function setup(actions: readonly ModelAction[], definitions = [createDemoTool()]) {
  const scripted = createScriptedModel(actions);
  const events: AgentEvent[] = [];
  const agent = createAgent({
    model: scripted.model,
    tools: createToolRegistry(definitions),
    buildContext: (state, tools) => ({ system: 'demo', messages: state.messages, tools }),
    events: (event) => {
      events.push(event);
    },
  });
  return { agent, scripted, events };
}
const lookup = (callId: string) => ({
  callId,
  name: 'lookup_concept',
  arguments: { topic: 'agent' },
});

test('same-round calls execute serially and both results enter the next model input exactly once', async () => {
  const order: string[] = [];
  const definition = createDemoTool();
  const serialTool: ToolDefinition = {
    ...definition,
    execute: async (parameters, context) => {
      order.push('start:' + context.operationId);
      await new Promise((resolve) => setTimeout(resolve, 2));
      order.push('end:' + context.operationId);
      return definition.execute(parameters, context);
    },
  };
  const run = setup(
    [
      { kind: 'tools', calls: [lookup('a'), lookup('b')] },
      { kind: 'final', text: 'done' },
    ],
    [serialTool],
  );
  const result = await run.agent.run(input);
  assert.equal(result.reason, 'completed');
  assert.deepEqual(order, [
    'start:request:demo:a',
    'end:request:demo:a',
    'start:request:demo:b',
    'end:request:demo:b',
  ]);
  assert.deepEqual(
    run.scripted.inputs[1]?.messages.map((message) => message.role),
    ['user', 'assistant', 'tool', 'tool'],
  );
  assert.equal(run.events.filter((event) => event.type === 'tool_finished').length, 2);
  assert.equal(run.events.filter((event) => event.type === 'task_finished').length, 1);
  assert.ok(Object.isFrozen(result.state.messages));
});

test('unknown, disallowed, forged scope and invalid parameters never reach the executor', async () => {
  let executions = 0;
  const tool = createDemoTool();
  const registry = createToolRegistry([
    {
      ...tool,
      execute() {
        executions += 1;
        return { status: 'success', data: null };
      },
    },
  ]);
  const invocation = {
    scope: input.scope,
    round: 1,
    operationId: 'trusted',
    signal: new AbortController().signal,
  };
  assert.equal(
    (await registry.execute({ ...lookup('a'), name: 'missing' }, invocation)).result.status,
    'not_found',
  );
  assert.equal(
    (
      await registry.execute(lookup('b'), {
        ...invocation,
        scope: { ...input.scope, action: 'submit_answer' },
      })
    ).result.status,
    'not_allowed',
  );
  assert.equal(
    (
      await registry.execute(
        { ...lookup('c'), arguments: { topic: 'agent', userId: 'other' } },
        invocation,
      )
    ).result.status,
    'invalid_input',
  );
  assert.equal(
    (await registry.execute({ ...lookup('d'), arguments: { topic: 'unknown' } }, invocation)).result
      .status,
    'invalid_input',
  );
  assert.equal(executions, 0);
  assert.equal(registry.descriptions({ ...input.scope, action: 'interrupt' }).length, 0);
});

test('tool errors are sanitized and fed back; later calls still execute without automatic retries', async () => {
  let executions = 0;
  const failing = {
    ...createDemoTool(),
    execute() {
      executions += 1;
      throw new BusinessError('conflict', 'secret database path');
    },
  };
  const run = setup(
    [
      { kind: 'tools', calls: [lookup('a'), lookup('b')] },
      { kind: 'final', text: 'Cannot proceed' },
    ],
    [failing],
  );
  const result = await run.agent.run(input);
  assert.equal(result.reason, 'completed');
  assert.equal(executions, 2);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(
    run.scripted.inputs[1]?.messages.filter((message) => message.role === 'tool').length,
    2,
  );
});

test('trusted scope is injected and registry description cannot be mutated', async () => {
  const definition = createDemoTool();
  let observedUser = '';
  const registry = createToolRegistry([
    {
      ...definition,
      execute(_parameters, context) {
        observedUser = context.scope.userId;
        assert.equal(context.operationId, 'business-operation');
        assert.ok(Object.isFrozen(context.scope));
        return { status: 'success', data: null };
      },
    },
  ]);
  const descriptions = registry.descriptions(input.scope);
  assert.ok(Object.isFrozen(descriptions));
  assert.ok(Object.isFrozen(descriptions[0]?.parameters));
  await registry.execute(lookup('a'), {
    scope: input.scope,
    round: 1,
    operationId: 'business-operation',
    signal: new AbortController().signal,
  });
  assert.equal(observedUser, 'user');
  assert.throws(() => createToolRegistry([definition, definition]));
});

test('entire malformed batch is rejected before any tool runs', async () => {
  const run = setup([{ kind: 'tools', calls: [lookup('same'), lookup('same')] }]);
  const result = await run.agent.run(input);
  assert.equal(result.reason, 'model_protocol_error');
  assert.equal(run.events.filter((event) => event.type === 'tool_finished').length, 0);
});

test('context and model cannot mutate Runtime state or replace the allowed tools', async () => {
  const registry = createToolRegistry([createDemoTool()]);
  const agent = createAgent({
    tools: registry,
    buildContext(state) {
      assert.throws(() => {
        (state.messages as unknown[]).push({ role: 'user', text: 'forged' });
      });
      return { system: 'demo', messages: state.messages, tools: [] };
    },
    async model(context) {
      assert.equal(context.tools.length, 1);
      assert.throws(() => {
        (context.messages as unknown[]).push({});
      });
      return { kind: 'final', text: 'done' };
    },
    events() {
      throw new Error('sink unavailable');
    },
  });
  const result = await agent.run(input);
  assert.equal(result.reason, 'completed');
  assert.equal(result.state.messages.length, 2);
});

test('async timeout signals cancellation and hides late failure; pre-cancelled calls never execute', async () => {
  let executions = 0;
  let cancelled = false;
  const registry = createToolRegistry([
    {
      ...createDemoTool(),
      async execute(_parameters, context) {
        executions += 1;
        await new Promise<void>((resolve) => {
          context.signal.addEventListener(
            'abort',
            () => {
              cancelled = true;
              resolve();
            },
            { once: true },
          );
        });
        throw new Error('late secret');
      },
    },
  ]);
  const invocation = {
    scope: input.scope,
    round: 1,
    operationId: 'op',
    signal: new AbortController().signal,
    timeoutMs: 5,
  };
  assert.equal((await registry.execute(lookup('a'), invocation)).result.status, 'timeout');
  assert.equal(cancelled, true);
  const cancelledController = new AbortController();
  cancelledController.abort();
  const cancelledResult = await registry.execute(lookup('b'), {
    ...invocation,
    signal: cancelledController.signal,
  });
  assert.equal(cancelledResult.validation, 'not_run');
  assert.equal(executions, 1);
});

test('model failure, pre-cancel and basic round limit terminate clearly', async () => {
  const failed = setup([]);
  assert.equal((await failed.agent.run(input)).reason, 'model_error');
  const controller = new AbortController();
  controller.abort();
  assert.equal((await failed.agent.run(input, controller.signal)).reason, 'cancelled');
  const looping = setup(
    Array.from({ length: 8 }, (_, index) => ({
      kind: 'tools' as const,
      calls: [lookup('call-' + index)],
    })),
  );
  const result = await looping.agent.run(input);
  assert.equal(result.reason, 'round_limit');
  assert.equal(result.state.round, 8);
});
