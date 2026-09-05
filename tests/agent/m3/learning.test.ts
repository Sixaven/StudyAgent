import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningRunner } from '../../../src/agent/learning/learning-task.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { createScriptedModel } from '../../../scripts/support/agent/agent-fakes.js';
import { createLearningScript, demoEvidenceId } from '../../../fixtures/agent/scenarios.js';
import { ModelProtocolError, type AgentEvent, type Model } from '../../../src/agent/contracts.js';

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
test('same task repeated save with new callId returns original step and emits one save event', async () => {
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
});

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
