import assert from 'node:assert/strict';
import test from 'node:test';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createContextBuilder, ContextOverflow } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import { createDemoTool } from '../../../scripts/support/agent/agent-fakes.js';
import { ScriptedChatModel } from '../../support/langchain/scripted-model.js';
import { createLearningRunner } from '../../../src/agent/learning/learning-task.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { demoEvidenceId } from '../../../fixtures/agent/scenarios.js';
import type { AgentEvent, TaskInput } from '../../../src/agent/contracts.js';

const input: TaskInput = {
  taskId: 't',
  scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
  text: 'Learn',
};
const dependencies = {
  tools: createToolRegistry([createDemoTool()]),
  buildContext: createContextBuilder(),
};
const call = (
  id: string,
  name = 'lookup_concept',
  args: Record<string, unknown> = { topic: 'agent' },
) => ({ id, name, args });
const batch = (...calls: ReturnType<typeof call>[]) =>
  new AIMessage({ content: '', tool_calls: calls });
const start = {
  action: 'start' as const,
  userId: 'u',
  requestId: 'start',
  topic: 'Agent',
  availableMinutes: 20,
  goal: 'Learn',
};

test('context trims complete old batches without changing framework history', async () => {
  const model = new ScriptedChatModel([
    batch(call('old')),
    batch(call('new')),
    new AIMessage('done'),
  ]);
  const events: AgentEvent[] = [];
  const result = await createLangChainEngine(model).run(input, {
    ...dependencies,
    buildContext: createContextBuilder({
      totalTokens: 500,
      outputTokens: 0,
      protocolTokens: 0,
      estimate: (value) => {
        const serialized = JSON.stringify(value);
        return serialized.includes('old') && serialized.includes('new') ? 500 : 100;
      },
    }),
    events: (event) => events.push(event),
  });
  assert.equal(result.reason, 'completed');
  assert.deepEqual(
    model.inputs[2]!.filter(ToolMessage.isInstance).map((message) => message.tool_call_id),
    ['new'],
  );
  assert.equal(result.state.messages.filter((message) => message.role === 'tool').length, 2);
  assert.ok(
    events.some(
      (event) => event.type === 'context_built' && event.budget.removed.includes('messages:1'),
    ),
  );
});

test('missing evidence and forged citations never count as successful learning delivery', async () => {
  for (const query of ['missing', 'Agent']) {
    const model = new ScriptedChatModel([
      batch(
        call('search', 'search_evidence', { query }),
        call('save', 'save_step', {
          kind: 'question',
          content: 'Question',
          assessmentLevel: 1,
          evidenceIds: ['forged'],
        }),
      ),
      new AIMessage('done'),
    ]);
    const result = await createLearningRunner({
      business: createLearningFake(),
      engine: createLangChainEngine(model),
    }).run(start);
    assert.equal(result.task?.reason, query === 'missing' ? 'no_evidence' : 'incomplete');
    assert.equal(result.snapshot?.nextSequence, 0);
    assert.equal(model.attempts, 2);
    assert.equal(
      result.task?.state.messages.filter((message) => message.role === 'tool').at(-1)?.observation
        .result.status,
      'invalid_input',
    );
  }
});

test('business failures are safe observations and do not cause an automatic retry', async () => {
  let attempts = 0;
  const tools = createToolRegistry([
    {
      ...createDemoTool(),
      execute() {
        attempts += 1;
        return { status: 'conflict', reason: 'Already saved' };
      },
    },
  ]);
  const result = await createLangChainEngine(
    new ScriptedChatModel([batch(call('a')), new AIMessage('cannot update')]),
  ).run(input, { ...dependencies, tools });
  assert.equal(attempts, 1);
  assert.equal(
    result.state.messages.filter((message) => message.role === 'tool')[0]?.observation.result
      .status,
    'conflict',
  );
});

test('LangChain bridges unknown, reserved and invalid tools into safe observations', async () => {
  const model = new ScriptedChatModel([
    batch(
      call('a', 'unknown'),
      call('b', 'lookup_concept', { userId: 'attacker' }),
      call('c', 'lookup_concept', {}),
    ),
    new AIMessage('done'),
  ]);
  const result = await createLangChainEngine(model).run(input, dependencies);
  assert.equal(result.reason, 'completed');
  assert.deepEqual(
    result.state.messages.filter((m) => m.role === 'tool').map((m) => m.observation.result.status),
    ['not_found', 'invalid_input', 'invalid_input'],
  );
  assert.equal(model.inputs.length, 2);
});

test('LangChain rejects malformed batches before any write and reused IDs before next batch', async () => {
  for (const message of [
    batch(call('a'), call('a')),
    new AIMessage({
      content: '',
      tool_calls: [call('a')],
      response_metadata: { finish_reason: 'length' },
    }),
    new AIMessage({
      content: '',
      invalid_tool_calls: [{ name: 'lookup_concept', args: '{', id: 'a', error: 'invalid' }],
    }),
  ]) {
    const result = await createLangChainEngine(new ScriptedChatModel([message])).run(
      input,
      dependencies,
    );
    assert.equal(result.reason, 'model_protocol_error');
    assert.equal(result.state.messages.filter((m) => m.role === 'tool').length, 0);
  }
  const result = await createLangChainEngine(
    new ScriptedChatModel([batch(call('a')), batch(call('a'))]),
  ).run(input, dependencies);
  assert.equal(result.reason, 'model_protocol_error');
  assert.equal(result.state.messages.filter((m) => m.role === 'tool').length, 1);
});

test('actual model/tool/repetition limits and context overflow terminate once', async () => {
  for (const [limits, expected] of [
    [{ maxRounds: 1 }, 'round_limit'],
    [{ maxToolCalls: 1 }, 'tool_limit'],
    [{ maxRepeatedCalls: 1 }, 'repeated_call'],
  ] as const) {
    const events: AgentEvent[] = [];
    const result = await createLangChainEngine(
      new ScriptedChatModel([batch(call('a'), call('b')), batch(call('c')), new AIMessage('done')]),
    ).run(input, { ...dependencies, limits, events: (e) => events.push(e) });
    assert.equal(result.reason, expected);
    assert.equal(events.filter((e) => e.type === 'task_finished').length, 1);
  }
  const model = new ScriptedChatModel([]);
  assert.equal(
    (
      await createLangChainEngine(model).run(input, {
        ...dependencies,
        buildContext() {
          throw new ContextOverflow();
        },
      })
    ).reason,
    'context_overflow',
  );
  assert.equal(model.attempts, 0);
});

test('deadlines and model timeout bound noncooperative calls; pre-cancellation makes no call', async () => {
  for (const [limits, expected] of [
    [{ modelTimeoutMs: 20 }, 'model_timeout'],
    [{ taskTimeoutMs: 20 }, 'deadline'],
  ] as const) {
    const result = await createLangChainEngine(
      new ScriptedChatModel([async () => new Promise(() => {})]),
    ).run(input, { ...dependencies, limits });
    assert.equal(result.reason, expected);
  }
  const controller = new AbortController();
  controller.abort();
  const model = new ScriptedChatModel([]);
  assert.equal(
    (await createLangChainEngine(model).run(input, dependencies, controller.signal)).reason,
    'cancelled',
  );
  assert.equal(model.attempts, 0);
});

test('dependent learning writes share one ordered batch, refresh facts, and complete through business rules', async () => {
  const model = new ScriptedChatModel([
    batch(
      call('search', 'search_evidence', { query: 'Agent' }),
      call('question', 'save_step', {
        kind: 'question',
        content: 'Who runs tools?',
        assessmentLevel: 1,
        evidenceIds: [demoEvidenceId],
      }),
    ),
    new AIMessage('question ready'),
    batch(
      call('search2', 'search_evidence', { query: 'Agent' }),
      call('evaluate', 'submit_evaluation', { result: 'correct', feedback: 'Good' }),
      call('summary', 'save_step', {
        kind: 'summary',
        content: 'Runtime runs tools',
        evidenceIds: [demoEvidenceId],
      }),
      call('complete', 'complete_session', {}),
    ),
    new AIMessage('done'),
  ]);
  const events: AgentEvent[] = [];
  const runner = createLearningRunner({
    business: createLearningFake(),
    engine: createLangChainEngine(model),
    events: (e) => events.push(e),
  });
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
  const second = await runner.run(answer);
  assert.equal(second.task?.reason, 'completed');
  assert.equal(second.snapshot?.session.status, 'completed');
  assert.equal((await runner.run({ ...answer, requestId: 'again' })).status, 'display');
  assert.equal(model.attempts, 4);
  assert.equal(events.filter((e) => e.type === 'step_saved').length, 2);
  assert.match(model.inputs[1]!.map((m) => m.text).join('\n'), /awaiting_answer/);
});

test('cancellation after save retains facts and emits save/finish once', async () => {
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  let version = 0;
  const tools = createToolRegistry([
    {
      description: {
        name: 'save_step',
        description: 'save',
        kind: 'write',
        parameters: { type: 'object' },
      },
      actions: ['start'],
      validate: () => ({}),
      execute() {
        version += 1;
        return { status: 'success', data: { id: 'saved' } };
      },
    },
  ]);
  const result = await createLangChainEngine(
    new ScriptedChatModel([batch(call('a', 'save_step', {}), call('b', 'save_step', {}))]),
  ).run(
    input,
    {
      ...dependencies,
      tools,
      events(e) {
        events.push(e);
        if (e.type === 'step_saved') {
          controller.abort();
        }
      },
      refreshFacts: () => ({
        scope: { userId: 'u', sessionId: 's', topicId: 'topic' },
        stateVersion: version,
        data: { saved: true },
      }),
    },
    controller.signal,
  );
  assert.equal(result.reason, 'cancelled');
  assert.equal(version, 1);
  assert.equal(result.state.facts?.stateVersion, 1);
  assert.equal(events.filter((e) => e.type === 'step_saved').length, 1);
  assert.equal(events.filter((e) => e.type === 'task_finished').length, 1);
});
