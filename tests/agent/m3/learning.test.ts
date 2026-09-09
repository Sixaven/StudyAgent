import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningRunner } from '../../../src/agent/learning/learning-task.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { createScriptedModel } from '../../../scripts/support/agent/agent-fakes.js';
import { createLearningScript, demoEvidenceId } from '../../../fixtures/agent/scenarios.js';
import {
  ModelProtocolError,
  type AgentEvent,
  type Model,
  type ModelAction,
  type ToolCall,
} from '../../../src/agent/contracts.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';

const start = {
  action: 'start' as const,
  userId: 'u',
  requestId: 'start',
  topic: 'Agent',
  availableMinutes: 20,
  goal: 'Learn',
};
test('learning action closes the loop, duplicate answer does not evaluate, conflicting answer is rejected', async () => {
  const business = createLearningFake();
  const events: AgentEvent[] = [];
  let calls = 0;
  const scripted = createLearningScript();
  const runner = createLearningRunner({
    business,
    model: async (...args) => {
      calls += 1;
      return scripted(...args);
    },
    events: (event) => events.push(event),
  });
  const first = await runner.run(start);
  assert.equal(first.task?.reason, 'completed');
  const snapshot = first.snapshot!;
  assert.equal(snapshot.session.status, 'awaiting_answer');
  const display = await runner.run({
    action: 'continue',
    userId: 'u',
    requestId: 'continue',
    sessionId: snapshot.session.id,
  });
  assert.equal(display.status, 'display');
  const beforeAnswer = calls;
  const answer = {
    action: 'submit_answer' as const,
    userId: 'u',
    requestId: 'answer',
    sessionId: snapshot.session.id,
    stepId: snapshot.currentStep!.id,
    answer: 'Runtime',
  };
  const submitted = await runner.run(answer);
  assert.equal(submitted.task?.reason, 'completed');
  assert.equal(submitted.snapshot?.session.status, 'completed');
  assert.ok(calls > beforeAnswer);
  const count = calls;
  const replay = await runner.run({ ...answer, requestId: 'again' });
  assert.equal(replay.status, 'display');
  assert.equal(calls, count);
  assert.equal(
    (await runner.run({ ...answer, requestId: 'changed', answer: 'different' })).status,
    'conflict',
  );
  assert.equal(events.filter((event) => event.type === 'step_saved').length, 2);
  assert.equal(events.filter((event) => event.type === 'task_finished').length, 2);
});
test('unknown topic clarifies without model; final words without writes are incomplete', async () => {
  let calls = 0;
  const runner = createLearningRunner({
    business: createLearningFake(),
    model: async () => {
      calls += 1;
      return { kind: 'final', text: 'Done' };
    },
  });
  assert.equal((await runner.run({ ...start, topic: 'unknown' })).status, 'needs_clarification');
  assert.equal(calls, 0);
  assert.equal((await runner.run(start)).task?.reason, 'incomplete');
});
test('no evidence ends honestly without a saved step', async () => {
  const scripted = createScriptedModel([
    {
      kind: 'tools',
      calls: [{ callId: 'q', name: 'search_evidence', arguments: { query: 'missing' } }],
    },
    { kind: 'final', text: '资料不足' },
  ]);
  const result = await createLearningRunner({
    business: createLearningFake(),
    model: scripted.model,
  }).run(start);
  assert.equal(result.task?.reason, 'no_evidence');
  assert.equal(result.snapshot?.nextSequence, 0);
});
test('same-session busy guard permits interruption and releases after cancellation', async () => {
  const business = createLearningFake();
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const model: Model = async (_context, signal) => {
    entered();
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });
  };
  let sessionId = '';
  const runner = createLearningRunner({
    business,
    model,
    onSnapshot: (snapshot) => {
      sessionId = snapshot.session.id;
    },
  });
  const pending = runner.run(start);
  await ready;
  assert.equal(
    (await runner.run({ action: 'continue', userId: 'u', requestId: 'busy', sessionId })).status,
    'busy',
  );
  const interrupted = await runner.run({
    action: 'interrupt',
    userId: 'u',
    requestId: 'stop',
    sessionId,
  });
  assert.equal((await pending).task?.reason, 'cancelled');
  assert.equal(interrupted.snapshot?.session.status, 'interrupted');
  assert.equal(
    (await runner.run({ action: 'resume', userId: 'u', requestId: 'resume', sessionId })).status,
    'display',
  );
});
test('protocol failures remain distinguishable from model transport failures', async () => {
  const result = await createLearningRunner({
    business: createLearningFake(),
    model: async () => {
      throw new ModelProtocolError('invalid');
    },
  }).run(start);
  assert.equal(result.task?.reason, 'model_protocol_error');
});
test('saved evaluation survives follow-up generation failure and replay does not call model', async () => {
  const business = createLearningFake();
  const initial = await createLearningRunner({ business, model: createLearningScript() }).run(
    start,
  );
  let count = 0;
  const runner = createLearningRunner({
    business,
    model: async () => {
      count += 1;
      if (count === 1) {
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'evaluate',
              name: 'submit_evaluation',
              arguments: { result: 'partial', feedback: 'Saved feedback' },
            },
          ],
        };
      }
      throw new Error('network');
    },
  });
  const answer = {
    action: 'submit_answer' as const,
    userId: 'u',
    requestId: 'answer',
    sessionId: initial.snapshot!.session.id,
    stepId: initial.snapshot!.currentStep!.id,
    answer: 'Original\n  answer',
  };
  const result = await runner.run(answer);
  assert.equal(result.task?.reason, 'model_error');
  assert.equal(
    business.context.getSubmission('u', answer.sessionId, answer.stepId)?.evaluation.feedback,
    'Saved feedback',
  );
  assert.equal((await runner.run(answer)).status, 'display');
  assert.equal(count, 2);
});
test('question delivery skips a redundant save in the same batch and emits one save event', async () => {
  const args = {
    kind: 'question',
    content: 'Question',
    assessmentLevel: 1,
    evidenceIds: [demoEvidenceId],
  };
  const scripted = createScriptedModel([
    {
      kind: 'tools',
      calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
    },
    {
      kind: 'tools',
      calls: [
        { callId: 'save1', name: 'save_step', arguments: args },
        { callId: 'save2', name: 'save_step', arguments: args },
      ],
    },
    { kind: 'final', text: 'Saved' },
  ]);
  const events: AgentEvent[] = [];
  const result = await createLearningRunner({
    business: createLearningFake(),
    model: scripted.model,
    events: (event) => events.push(event),
  }).run(start);
  assert.equal(result.task?.reason, 'completed');
  assert.equal(result.snapshot?.nextSequence, 1);
  assert.equal(events.filter((event) => event.type === 'step_saved').length, 1);
  assert.equal(scripted.inputs.length, 2);
  assert.equal(events.filter((event) => event.type === 'tool_started').length, 2);
});

for (const engineName of ['manual', 'langchain'] as const) {
  test(`${engineName}: failed question write cannot turn a saved explanation into delivery`, async () => {
    const business = createLearningFake();
    const scripted = createScriptedModel([
      {
        kind: 'tools',
        calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
      },
      {
        kind: 'tools',
        calls: [
          {
            callId: 'explain',
            name: 'save_step',
            arguments: { kind: 'explanation', content: 'Saved', evidenceIds: [demoEvidenceId] },
          },
          {
            callId: 'question',
            name: 'save_step',
            arguments: {
              kind: 'question',
              content: 'Not saved',
              assessmentLevel: 1,
              evidenceIds: [demoEvidenceId],
            },
          },
        ],
      },
      { kind: 'final', text: 'Done' },
    ]);
    const result = await createLearningRunner({
      business: {
        ...business,
        steps: {
          ...business.steps,
          append(input) {
            if (input.kind === 'question') {
              throw new Error('Storage write failed');
            }
            return business.steps.append(input);
          },
        },
      },
      engine: createScriptEngine(engineName, scripted.model),
    }).run(start);
    assert.equal(result.task?.reason, 'incomplete');
    assert.equal(result.snapshot?.nextSequence, 1);
    assert.equal(result.snapshot?.currentStep?.kind, 'explanation');
    assert.equal(
      result.task?.state.messages.filter((message) => message.role === 'tool').at(-1)?.observation
        .result.status,
      'internal_error',
    );
  });
  for (const scenario of [
    'question',
    'practice',
    'explanation',
    'invalid',
    'cancel',
    'refresh_error',
  ] as const) {
    test(`${engineName}: last-round delivery boundary: ${scenario}`, async () => {
      const business = createLearningFake();
      const controller = new AbortController();
      const events: AgentEvent[] = [];
      let saved = false;
      const getSession = business.context.getSession;
      const port = {
        ...business,
        context: {
          ...business.context,
          getSession(userId: string, sessionId: string) {
            if (saved && scenario === 'refresh_error') {
              throw new Error('Snapshot unavailable after commit');
            }
            return getSession(userId, sessionId);
          },
        },
      };
      const step = (callId: string, kind: string): ToolCall => ({
        callId,
        name: 'save_step',
        arguments: {
          kind,
          content: callId,
          ...(kind === 'question' || kind === 'practice' ? { assessmentLevel: 1 } : {}),
          evidenceIds: [scenario === 'invalid' ? 'forged' : demoEvidenceId],
        },
      });
      const partial = scenario === 'explanation' || scenario === 'invalid';
      const writes = [step('explanation', 'explanation')];
      if (!partial) {
        writes.push(step('question', scenario === 'practice' ? 'practice' : 'question'));
        writes.push(step('never-executed', 'summary'));
      }
      const actions: ModelAction[] = [
        {
          kind: 'tools',
          calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
        },
        { kind: 'tools', calls: writes },
      ];
      const scripted = createScriptedModel(actions);
      const runner = createLearningRunner({
        business: port,
        engine: createScriptEngine(engineName, scripted.model),
        limits: { maxRounds: 2 },
        events(event) {
          events.push(event);
          if (
            event.type === 'step_saved' &&
            events.filter((item) => item.type === 'step_saved').length === 2
          ) {
            saved = true;
            if (scenario === 'cancel') {
              controller.abort();
            }
          }
        },
      });
      // refresh_error intentionally makes the runner's final business read fail too.
      if (scenario === 'refresh_error') {
        await assert.rejects(runner.run(start), /Snapshot unavailable/);
        assert.equal(
          events.filter((event) => event.type === 'task_finished').at(-1)?.reason,
          'runtime_error',
        );
      } else {
        const result = await runner.run(start, controller.signal);
        let expected = 'completed';
        let steps = 2;
        if (scenario === 'cancel') {
          expected = 'cancelled';
        } else if (partial) {
          expected = 'round_limit';
          steps = scenario === 'invalid' ? 0 : 1;
        }
        assert.equal(result.task?.reason, expected);
        assert.equal(result.snapshot?.nextSequence, steps);
        assert.equal(
          result.task?.state.messages.filter((message) => message.role === 'tool').length,
          ['explanation', 'invalid'].includes(scenario) ? 2 : 3,
        );
        if (scenario === 'cancel') {
          const resumed = await runner.run({
            action: 'continue',
            userId: 'u',
            requestId: 'display',
            sessionId: result.snapshot!.session.id,
          });
          assert.equal(resumed.status, 'display');
        }
      }
      assert.equal(scripted.inputs.length, 2);
      assert.equal(events.filter((event) => event.type === 'task_finished').length, 1);
      assert.equal(
        events.some((event) => event.type === 'tool_started' && event.callId === 'never-executed'),
        false,
      );
    });
  }

  for (const kind of ['explanation', 'summary'] as const) {
    test(`${engineName}: final text after only ${kind} is incomplete`, async () => {
      const scripted = createScriptedModel([
        {
          kind: 'tools',
          calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
        },
        {
          kind: 'tools',
          calls: [
            {
              callId: 'save',
              name: 'save_step',
              arguments: { kind, content: 'Partial work', evidenceIds: [demoEvidenceId] },
            },
          ],
        },
        { kind: 'final', text: 'Done' },
      ]);
      const result = await createLearningRunner({
        business: createLearningFake(),
        engine: createScriptEngine(engineName, scripted.model),
      }).run(start);
      assert.equal(result.task?.reason, 'incomplete');
      assert.equal(result.snapshot?.nextSequence, 1);
    });
  }

  for (const next of ['none', 'question', 'complete'] as const) {
    test(`${engineName}: submitted evaluation needs next delivery: ${next}`, async () => {
      const business = createLearningFake();
      const initial = await createLearningRunner({ business, model: createLearningScript() }).run(
        start,
      );
      const calls: ToolCall[] = [
        {
          callId: 'evaluate',
          name: 'submit_evaluation',
          arguments: { result: 'correct', feedback: 'Saved' },
        },
      ];
      if (next !== 'none') {
        calls.push({
          callId: 'save',
          name: 'save_step',
          arguments: {
            kind: next === 'question' ? 'question' : 'summary',
            content: 'Next',
            evidenceIds: [demoEvidenceId],
            ...(next === 'question' ? { assessmentLevel: 1 } : {}),
          },
        });
      }
      if (next === 'complete') {
        calls.push({ callId: 'complete', name: 'complete_session', arguments: {} });
      }
      const scripted = createScriptedModel([{ kind: 'tools', calls }]);
      const runner = createLearningRunner({
        business,
        engine: createScriptEngine(engineName, scripted.model),
        limits: { maxRounds: 1 },
      });
      const answer = {
        action: 'submit_answer' as const,
        userId: 'u',
        requestId: 'answer',
        sessionId: initial.snapshot!.session.id,
        stepId: initial.snapshot!.currentStep!.id,
        answer: 'Runtime',
      };
      const result = await runner.run(answer);
      assert.equal(result.task?.reason, next === 'none' ? 'round_limit' : 'completed');
      const statuses = { none: 'in_progress', question: 'awaiting_answer', complete: 'completed' };
      assert.equal(result.snapshot?.session.status, statuses[next]);
      assert.ok(business.context.getSubmission('u', answer.sessionId, answer.stepId));
      assert.equal((await runner.run(answer)).status, 'display');
      assert.equal(scripted.inputs.length, 1);
    });
  }
}

test('model receives field and hint and can correct a validation failure in the next round', async () => {
  const business = createLearningFake();
  let round = 0;
  const model: Model = async (context) => {
    round += 1;
    if (round === 1) {
      return {
        kind: 'tools',
        calls: [
          { callId: 'invalid', name: 'search_evidence', arguments: { query: 'Agent', count: 9 } },
        ],
      };
    }
    if (round === 2) {
      const feedback = context.messages.find((message) => message.role === 'tool');
      assert.equal(feedback?.role, 'tool');
      assert.equal(feedback.observation.result.status, 'invalid_input');
      assert.equal(feedback.observation.result.field, 'count');
      assert.ok(feedback.observation.result.hint);
      return {
        kind: 'tools',
        calls: [
          { callId: 'corrected', name: 'search_evidence', arguments: { query: 'Agent', count: 1 } },
        ],
      };
    }
    if (round === 3) {
      return {
        kind: 'tools',
        calls: [
          {
            callId: 'saved',
            name: 'save_step',
            arguments: {
              kind: 'question',
              content: 'Who executes tools?',
              assessmentLevel: 1,
              evidenceIds: [demoEvidenceId],
            },
          },
        ],
      };
    }
    return { kind: 'final', text: 'Question saved' };
  };
  const result = await createLearningRunner({ business, model }).run(start);
  assert.equal(result.task?.reason, 'completed');
  assert.equal(result.snapshot?.nextSequence, 1);
});
