import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent } from '../../src/bootstrap/agent/create-agent.js';
import { createContextBuilder, ContextOverflow } from '../../src/agent/runtime/context.js';
import { repetitionKey } from '../../src/agent/runtime/limits.js';
import { createToolRegistry } from '../../src/agent/tools/tools.js';
import { createDemoTool, createScriptedModel } from '../../scripts/support/agent/agent-fakes.js';
import type {
  AgentEvent,
  BusinessFacts,
  RuntimeTaskState,
  TaskInput,
  TaskMessage,
  Model,
} from '../../src/agent/contracts.js';

const input: TaskInput = {
  taskId: 'task',
  scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
  text: 'learn',
};
const call = (callId: string) => ({
  callId,
  name: 'lookup_concept',
  arguments: { topic: 'agent' },
});
const facts = (stateVersion: number): BusinessFacts => ({
  scope: { userId: 'u', sessionId: 's', topicId: 't' },
  stateVersion,
  data: { level: stateVersion },
});
const tools = () => createToolRegistry([createDemoTool()]);
function batch(id: string): TaskMessage[] {
  return [
    { role: 'assistant', action: { kind: 'tools', calls: [call(id)] } },
    {
      role: 'tool',
      observation: {
        callId: id,
        toolName: 'lookup_concept',
        round: 1,
        validation: 'passed',
        result: { status: 'success', data: 'evidence-' + id },
        elapsedMs: 0,
        inputSummary: '',
        outputSummary: 'success',
      },
    },
  ];
}
function state(messages: TaskMessage[]): RuntimeTaskState {
  return { input, round: 2, messages, terminationReason: null };
}

test('context removes whole old rounds and optional evidence without changing history or tools', () => {
  const messages: TaskMessage[] = [
    { role: 'user', text: input.text },
    ...batch('old'),
    ...batch('new'),
  ];
  const original = structuredClone(messages);
  const descriptions = tools().descriptions(input.scope);
  const build = createContextBuilder({
    totalTokens: 500,
    outputTokens: 0,
    protocolTokens: 0,
    estimate: (value) => (JSON.stringify(value).includes('evidence-old') ? 500 : 100),
  });
  const context = build(state(messages), descriptions);
  assert.equal(context.messages.length, 3);
  assert.equal(context.tools, descriptions);
  assert.deepEqual(messages, original);
  assert.deepEqual(context.budget?.removed, ['messages:1']);
  assert.ok(Object.isFrozen(context.messages));
  assert.throws(() => (context.messages as TaskMessage[]).pop());
});

test('required context and incomplete protocol fail clearly; evidence is never cut mid-entry', () => {
  const build = createContextBuilder({
    totalTokens: 200,
    outputTokens: 0,
    protocolTokens: 0,
    estimate: () => 150,
  });
  assert.throws(() => build(state([{ role: 'user', text: 'large' }]), []), ContextOverflow);
  assert.throws(() => createContextBuilder()(state(batch('x').slice(0, 1)), []), /Incomplete/);
  const evidence = {
    id: 'source',
    source: 'evidence' as const,
    data: { text: 'original', location: 'chapter' },
  };
  const context = createContextBuilder({
    totalTokens: 300,
    outputTokens: 0,
    protocolTokens: 0,
    estimate: (value) => (JSON.stringify(value).includes('original') ? 500 : 100),
  })({ ...state([{ role: 'user', text: 'x' }]), input: { ...input, fragments: [evidence] } }, []);
  assert.deepEqual(context.fragments, []);
  assert.deepEqual(evidence.data, { text: 'original', location: 'chapter' });
});

test('budget overflow stops before model and terminates once', async () => {
  let calls = 0;
  const events: AgentEvent[] = [];
  const result = await createAgent({
    tools: tools(),
    context: { totalTokens: 10, outputTokens: 0, protocolTokens: 0 },
    model: async () => {
      calls += 1;
      return { kind: 'final', text: 'done' };
    },
    events: (event) => {
      events.push(event);
    },
  }).run(input);
  assert.equal(result.reason, 'context_overflow');
  assert.equal(calls, 0);
  assert.equal(events.filter((event) => event.type === 'task_finished').length, 1);
});

test('model timeout discards late deltas and final actions even when adapter ignores abort', async () => {
  const events: AgentEvent[] = [];
  let release: () => void = () => {};
  const model: Model = async (_context, _signal, onDelta) => {
    onDelta?.('early');
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    onDelta?.('late');
    return { kind: 'final', text: 'late' };
  };
  const result = await createAgent({
    model,
    tools: tools(),
    limits: { modelTimeoutMs: 5 },
    events: (event) => {
      events.push(event);
    },
  }).run(input);
  assert.equal(result.reason, 'model_timeout');
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(
    events.filter((event) => event.type === 'model_delta').map((event) => event.text),
    ['early'],
  );
  assert.equal(events.at(-1)?.type, 'task_finished');
});

test('task deadline and external cancellation interrupt a hanging model', async () => {
  const model: Model = () => new Promise(() => {});
  const deadline = await createAgent({
    model,
    tools: tools(),
    limits: { taskTimeoutMs: 5, modelTimeoutMs: 100 },
  }).run(input);
  assert.equal(deadline.reason, 'deadline');
  const controller = new AbortController();
  const pending = createAgent({ model, tools: tools() }).run(input, controller.signal);
  controller.abort();
  assert.equal((await pending).reason, 'cancelled');
});

test('tool total and round bounds stop at their exact boundaries', async () => {
  const scripted = () =>
    createScriptedModel([
      { kind: 'tools', calls: [call('a'), call('b')] },
      { kind: 'final', text: 'done' },
    ]);
  const total = await createAgent({
    model: scripted().model,
    tools: tools(),
    limits: { maxToolCalls: 1 },
  }).run(input);
  assert.equal(total.reason, 'tool_limit');
  assert.equal(total.state.messages.filter((item) => item.role === 'tool').length, 1);
  const round = await createAgent({
    model: scripted().model,
    tools: tools(),
    limits: { maxRounds: 1 },
  }).run(input);
  assert.equal(round.reason, 'round_limit');
  assert.equal(round.state.round, 1);
});

test('repeat identity normalizes keys and includes scope and business version', () => {
  const left = { ...call('a'), arguments: { b: 2, a: 1 } };
  const right = { ...call('b'), arguments: { a: 1, b: 2 } };
  assert.equal(repetitionKey(left, input.scope, 1), repetitionKey(right, input.scope, 1));
  assert.notEqual(repetitionKey(left, input.scope, 1), repetitionKey(right, input.scope, 2));
  assert.notEqual(
    repetitionKey(left, input.scope, 1),
    repetitionKey(right, { ...input.scope, sessionId: 'other' }, 1),
  );
});

test('successful writes refresh trusted facts before next call and permit progress with repeated arguments', async () => {
  let version = 0;
  const model = createScriptedModel([
    { kind: 'tools', calls: [call('a'), call('b'), call('c')] },
    { kind: 'final', text: 'done' },
  ]);
  const tool = createDemoTool();
  const result = await createAgent({
    model: model.model,
    tools: createToolRegistry([{ ...tool, description: { ...tool.description, kind: 'write' } }]),
    refreshFacts: () => facts(++version),
  }).run({ ...input, facts: facts(0) });
  assert.equal(result.reason, 'completed');
  assert.equal(result.state.facts?.stateVersion, 3);
  assert.equal(model.inputs[1]?.facts?.stateVersion, 3);
  assert.equal(input.facts, undefined);
});

test('sync write succeeds before cancellation, later calls never start; sink failures are harmless', async () => {
  const controller = new AbortController();
  let writes = 0;
  const events: AgentEvent[] = [];
  const tool = createDemoTool();
  const scripted = createScriptedModel([{ kind: 'tools', calls: [call('a'), call('b')] }]);
  const result = await createAgent({
    model: scripted.model,
    tools: createToolRegistry([
      {
        ...tool,
        execute() {
          writes += 1;
          controller.abort();
          return { status: 'success', data: 'saved' };
        },
      },
    ]),
    events(event) {
      events.push(event);
      throw new Error('sink');
    },
  }).run(input, controller.signal);
  assert.equal(result.reason, 'cancelled');
  assert.equal(writes, 1);
  const observations = result.state.messages.filter((item) => item.role === 'tool');
  assert.equal(observations[0]?.observation.result.status, 'success');
  assert.equal(events.filter((event) => event.type === 'tool_started').length, 1);
  assert.equal(events.filter((event) => event.type === 'task_finished').length, 1);
});

test('async tool timeout returns observation and permits next model decision', async () => {
  const scripted = createScriptedModel([
    { kind: 'tools', calls: [call('a')] },
    { kind: 'final', text: 'retry later' },
  ]);
  const result = await createAgent({
    model: scripted.model,
    tools: createToolRegistry([{ ...createDemoTool(), execute: () => new Promise(() => {}) }]),
    limits: { toolTimeoutMs: 5 },
  }).run(input);
  assert.equal(result.reason, 'completed');
  const observation = result.state.messages.find((item) => item.role === 'tool');
  assert.equal(observation?.observation.result.status, 'timeout');
});

test('snapshot refresh rejects regressions and wrong scope without hiding successful writes', async () => {
  const definition = createDemoTool();
  const writes = createToolRegistry([
    { ...definition, description: { ...definition.description, kind: 'write' } },
  ]);
  for (const updated of [
    facts(0),
    { ...facts(2), scope: { ...facts(2).scope, topicId: 'other' } },
  ]) {
    const scripted = createScriptedModel([{ kind: 'tools', calls: [call('a')] }]);
    const result = await createAgent({
      model: scripted.model,
      tools: writes,
      refreshFacts: () => updated,
    }).run({ ...input, facts: facts(1) });
    assert.equal(result.reason, 'runtime_error');
    assert.equal(result.state.facts?.stateVersion, 1);
    assert.equal(
      result.state.messages.find((item) => item.role === 'tool')?.observation.result.status,
      'success',
    );
  }
});

test('stale supplementary facts are removed only within matching scope', () => {
  const fragments = [
    { id: 'old', source: 'history' as const, data: 'old', facts: facts(1) },
    {
      id: 'other',
      source: 'history' as const,
      data: 'other',
      facts: { ...facts(1), scope: { ...facts(1).scope, topicId: 'other' } },
    },
  ];
  const context = createContextBuilder()(
    { ...state([{ role: 'user', text: 'x' }]), facts: facts(2), input: { ...input, fragments } },
    [],
  );
  assert.deepEqual(
    context.fragments?.map((item) => item.id),
    ['other'],
  );
  assert.deepEqual(context.budget?.removed, ['old']);
});

test('elapsed deadline after synchronous work preserves result and blocks later calls', async () => {
  const scripted = createScriptedModel([{ kind: 'tools', calls: [call('a'), call('b')] }]);
  const result = await createAgent({
    model: scripted.model,
    tools: createToolRegistry([
      {
        ...createDemoTool(),
        execute() {
          const until = performance.now() + 15;
          while (performance.now() < until) {
            // Emulate a local synchronous transaction which timers cannot interrupt.
          }
          return { status: 'success', data: 'committed' };
        },
      },
    ]),
    limits: { taskTimeoutMs: 10 },
  }).run(input);
  assert.equal(result.reason, 'deadline');
  assert.equal(result.state.messages.filter((item) => item.role === 'tool').length, 1);
  assert.equal(
    result.state.messages.find((item) => item.role === 'tool')?.observation.result.status,
    'success',
  );
});
