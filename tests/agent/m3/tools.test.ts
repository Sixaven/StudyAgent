import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { createLearningTools } from '../../../src/agent/tools/learning-tools.js';
import { demoEvidenceId } from '../../../fixtures/agent/scenarios.js';

function setup(action: 'start' | 'continue' = 'start') {
  const business = createLearningFake();
  const session = business.sessions.start({
    userId: 'u',
    topicId: 'agent',
    originalRequest: 'Agent',
    availableMinutes: 20,
    goal: 'Learn',
    operationId: 'start',
  });
  const scope = { userId: 'u', sessionId: session.id, requestId: 'r', action };
  const tools = createLearningTools(business, scope);
  let calls = 0;
  const execute = async (name: string, argumentsValue: unknown, offer = true) => {
    const observation = await tools.registry.execute(
      {
        callId: String(++calls),
        name,
        arguments: argumentsValue,
      },
      {
        scope,
        round: 1,
        operationId: 'ignored-model-call-id',
        signal: new AbortController().signal,
      },
    );
    if (offer && name === 'search_evidence') {
      tools.observeContext({ system: '', tools: [], messages: [{ role: 'tool', observation }] });
    }
    return observation;
  };
  return { business, session, tools, execute };
}

test('retrieved evidence cannot be saved until it is offered to the model', async () => {
  const f = setup();
  const observation = await f.execute('search_evidence', { query: 'Agent' }, false);
  const step = { kind: 'explanation', content: 'Fact', evidenceIds: [demoEvidenceId] };
  assert.equal((await f.execute('save_step', step)).result.status, 'invalid_input');
  assert.equal(f.tools.refresh().nextSequence, 0);
  f.tools.observeContext({ system: '', tools: [], messages: [{ role: 'tool', observation }] });
  assert.equal((await f.execute('save_step', step)).result.status, 'success');
});
test('rejects trusted-field injection, unknown parameters, forged evidence and unearned completion', async () => {
  const f = setup();
  assert.equal(
    (await f.execute('search_evidence', { query: 'Agent', userId: 'other' })).result.status,
    'invalid_input',
  );
  assert.equal(
    (await f.execute('search_evidence', { query: 'Agent', filter: 'arbitrary' })).result.status,
    'invalid_input',
  );
  assert.equal(
    (await f.execute('save_step', { kind: 'explanation', content: 'Fact', evidenceIds: ['fake'] }))
      .result.status,
    'invalid_input',
  );
  assert.equal((await f.execute('complete_session', {})).result.status, 'not_allowed');
  assert.equal(f.tools.refresh().nextSequence, 0);
  const continuing = setup('continue');
  assert.equal((await continuing.execute('complete_session', {})).result.status, 'conflict');
});
test('same-round second question cannot bypass fresh business state', async () => {
  const f = setup();
  await f.execute('search_evidence', { query: 'Agent' });
  assert.equal(
    (
      await f.execute('save_step', {
        kind: 'question',
        content: 'Q1',
        assessmentLevel: 1,
        evidenceIds: [demoEvidenceId],
      })
    ).result.status,
    'success',
  );
  assert.equal(
    (
      await f.execute('save_step', {
        kind: 'question',
        content: 'Q2',
        assessmentLevel: 2,
        evidenceIds: [demoEvidenceId],
      })
    ).result.status,
    'conflict',
  );
  assert.equal(f.tools.refresh().nextSequence, 1);
});
test('snapshot refresh advances version and fake internal error is not exposed', async () => {
  const f = setup();
  const before = f.tools.refresh().stateVersion;
  await f.execute('search_evidence', { query: 'Agent' });
  await f.execute('save_step', {
    kind: 'summary',
    content: 'Summary',
    evidenceIds: [demoEvidenceId],
  });
  assert.ok(f.tools.refresh().stateVersion > before);
  f.business.knowledge.query = () => {
    throw new Error('secret-stack-and-sql');
  };
  const result = await f.execute('search_evidence', { query: 'Agent' });
  assert.equal(result.result.status, 'internal_error');
  assert.doesNotMatch(JSON.stringify(result), /secret-stack/);
});

test('assessment level mismatch gives actionable safe guidance and a corrected call succeeds', async () => {
  const f = setup();
  await f.execute('search_evidence', { query: 'Agent' });
  const rejected = await f.execute('save_step', {
    kind: 'explanation',
    content: 'Tool loop',
    assessmentLevel: 1,
    evidenceIds: [demoEvidenceId],
  });
  assert.equal(rejected.result.status, 'invalid_input');
  assert.equal(rejected.result.field, 'assessmentLevel');
  assert.match(rejected.result.hint!, /省略 assessmentLevel/);
  assert.equal(f.tools.refresh().nextSequence, 0);
  const corrected = await f.execute('save_step', {
    kind: 'question',
    content: 'Who executes tools?',
    assessmentLevel: 1,
    evidenceIds: [demoEvidenceId],
  });
  assert.equal(corrected.result.status, 'success');
  assert.equal(f.tools.refresh().session.status, 'awaiting_answer');
});

test('repeated evaluation with changed model feedback returns the original saved evaluation', async () => {
  const f = setup();
  await f.execute('search_evidence', { query: 'Agent' });
  await f.execute('save_step', {
    kind: 'question',
    content: 'Who executes tools?',
    assessmentLevel: 1,
    evidenceIds: [demoEvidenceId],
  });
  const stepId = f.tools.refresh().currentStep!.id;
  const scope = {
    userId: 'u',
    sessionId: f.session.id,
    requestId: 'answer-request',
    action: 'submit_answer' as const,
  };
  const tools = createLearningTools(f.business, scope, { stepId, answer: 'Runtime' });
  for (const [index, feedback] of ['original feedback', 'different feedback'].entries()) {
    const observation = await tools.registry.execute(
      {
        callId: String(index),
        name: 'submit_evaluation',
        arguments: { result: 'correct', feedback },
      },
      { scope, round: index + 1, operationId: 'unused', signal: new AbortController().signal },
    );
    assert.equal(observation.result.status, 'success');
  }
  assert.equal(
    f.business.context.getSubmission('u', f.session.id, stepId)?.evaluation.feedback,
    'original feedback',
  );
});

test('invalid fields return bounded actionable guidance without echoing input values', async () => {
  const f = setup();
  const cases = [
    ['search_evidence', { query: 'Agent', count: 0 }, 'count'],
    ['search_evidence', { query: 'Agent', count: null }, 'count'],
    ['search_evidence', { query: '' }, 'query'],
    ['search_evidence', { query: 'Agent', userId: 'sensitive-value' }, 'userId'],
    ['read_history', { kind: 'sessions', limit: 11 }, 'limit'],
    ['read_history', { kind: ['sessions'] }, 'kind'],
    ['save_step', { kind: 'invalid', content: 'x', evidenceIds: [] }, 'kind'],
    ['save_step', { kind: 'explanation', content: 'x', evidenceIds: [] }, 'evidenceIds'],
    [
      'save_step',
      { kind: 'question', content: 'x', evidenceIds: [demoEvidenceId] },
      'assessmentLevel',
    ],
    ['save_step', { kind: 'explanation', content: '', evidenceIds: [demoEvidenceId] }, 'content'],
    ['save_step', { kind: 'explanation', content: 'x', evidenceIds: [null] }, 'evidenceIds[0]'],
  ] as const;
  for (const [tool, input, field] of cases) {
    const observation = await f.execute(tool, input);
    assert.equal(observation.result.status, 'invalid_input');
    assert.equal(observation.result.field, field);
    assert.ok(observation.result.hint);
    assert.notEqual(observation.result.reason, 'Invalid tool parameters');
    assert.doesNotMatch(JSON.stringify(observation), /sensitive-value/);
  }
  assert.equal(f.tools.refresh().nextSequence, 0);
});

test('known business conflicts describe the missing precondition and recovery', async () => {
  const f = setup('continue');
  const noSummary = await f.execute('complete_session', {});
  assert.equal(noSummary.result.status, 'conflict');
  assert.match(noSummary.result.reason, /总结/);
  assert.match(noSummary.result.hint!, /summary/);
  await f.execute('search_evidence', { query: 'Agent' });
  await f.execute('save_step', {
    kind: 'question',
    content: 'Question',
    assessmentLevel: 1,
    evidenceIds: [demoEvidenceId],
  });
  for (const [name, input] of [
    ['complete_session', {}],
    ['save_step', { kind: 'explanation', content: 'More', evidenceIds: [demoEvidenceId] }],
  ] as const) {
    const observation = await f.execute(name, input);
    assert.equal(observation.result.status, 'conflict');
    assert.match(observation.result.reason, /等待用户回答/);
    assert.match(observation.result.hint!, /展示已有问题/);
  }
  assert.equal(f.tools.refresh().nextSequence, 1);
});

test('unknown evidence identifies the field and does not save content', async () => {
  const f = setup();
  const observation = await f.execute('save_step', {
    kind: 'explanation',
    content: 'Fact',
    evidenceIds: ['forged'],
  });
  assert.equal(observation.result.status, 'invalid_input');
  assert.equal(observation.result.field, 'evidenceIds');
  assert.match(observation.result.hint!, /evidenceId/);
  assert.equal(f.tools.refresh().nextSequence, 0);
});
