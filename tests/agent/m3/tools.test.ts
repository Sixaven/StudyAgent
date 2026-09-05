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
  const execute = (name: string, argumentsValue: unknown) =>
    tools.registry.execute(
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
  return { business, session, tools, execute };
}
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
