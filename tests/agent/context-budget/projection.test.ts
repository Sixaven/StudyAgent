import assert from 'node:assert/strict';
import test from 'node:test';
import { demoEvidence, demoEvidenceId } from '../../../fixtures/agent/scenarios.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { createLearningRunner, snapshotFacts } from '../../../src/agent/learning/learning-task.js';
import {
  projectLearningContext,
  learningFragments,
  uniqueEvidence,
} from '../../../src/agent/context/projection.js';
import { createContextBuilder, ContextOverflow } from '../../../src/agent/runtime/context.js';
import { modelMessages } from '../../../src/agent/context/budget.js';
import { jsonData } from '../../../src/agent/tools/learning-inputs.js';
import type {
  AgentEvent,
  ContextSnapshot,
  RuntimeTaskState,
  TaskMessage,
} from '../../../src/agent/contracts.js';

const start = {
  action: 'start' as const,
  userId: 'u',
  requestId: 'start',
  topic: 'Agent',
  availableMinutes: 20,
  goal: 'Learn',
};

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: long saved explanation appears once, raw results and saved events remain complete`, async () => {
    const business = createLearningFake();
    const content = 'LONG_EXPLANATION_' + 'x'.repeat(3000);
    let round = 0;
    const events: AgentEvent[] = [];
    const runner = createLearningRunner({
      business,
      events: (event) => events.push(event),
      engine: createScriptEngine(name, async (context) => {
        round += 1;
        if (round === 1) {
          return {
            kind: 'tools',
            calls: [{ callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } }],
          };
        }
        if (round === 2) {
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'save',
                name: 'save_step',
                arguments: { kind: 'explanation', content, evidenceIds: [demoEvidenceId] },
              },
            ],
          };
        }
        const wire = JSON.stringify(modelMessages(context));
        assert.equal(wire.split(content).length - 1, 1);
        assert.equal(wire.split(demoEvidence.text).length - 1, 1);
        const receipt = context.messages.filter((message) => message.role === 'tool').at(-1)!;
        assert.equal(receipt.observation.result.status, 'success');
        assert.doesNotMatch(JSON.stringify(receipt.observation.result), /LONG_EXPLANATION/);
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'question',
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
      }),
    });
    const result = await runner.run(start);
    assert.equal(result.task?.reason, 'completed');
    assert.equal(round, 3);
    const original = result.task!.state.messages.filter(
      (message) => message.role === 'tool' && message.observation.callId === 'save',
    )[0]!;
    assert.match(JSON.stringify(original), /LONG_EXPLANATION/);
    assert.equal(events.filter((event) => event.type === 'step_saved').length, 2);
    assert.deepEqual(result.snapshot!.currentStep!.references, [demoEvidence]);
  });

  test(`${name}: long original question and answer survive assessment projection`, async () => {
    const business = createLearningFake();
    const session = business.sessions.start({
      userId: 'u',
      topicId: 'agent',
      originalRequest: 'Agent',
      availableMinutes: 20,
      goal: 'Learn',
      operationId: 's',
    });
    const content = 'QUESTION_' + 'q'.repeat(1200);
    const answer = 'ANSWER_' + 'a'.repeat(1000);
    const question = business.steps.append({
      userId: 'u',
      sessionId: session.id,
      operationId: 'q',
      sequence: 0,
      kind: 'question',
      content,
      assessmentLevel: 1,
      references: [demoEvidence],
    });
    let round = 0;
    const runner = createLearningRunner({
      business,
      engine: createScriptEngine(name, async (context) => {
        round += 1;
        const wire = JSON.stringify(modelMessages(context));
        assert.equal(wire.split(content).length - 1, 1);
        assert.equal(wire.split(answer).length - 1, 1);
        assert.equal(wire.split(demoEvidence.text).length - 1, 1);
        if (round === 1) {
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'eval',
                name: 'submit_evaluation',
                arguments: { result: 'correct', feedback: 'FEEDBACK_' + 'f'.repeat(500) },
              },
            ],
          };
        }
        assert.equal(wire.split('FEEDBACK_').length - 1, 1);
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'next',
              name: 'save_step',
              arguments: {
                kind: 'question',
                content: 'Next?',
                assessmentLevel: 1,
                evidenceIds: [demoEvidenceId],
              },
            },
          ],
        };
      }),
    });
    const result = await runner.run({
      action: 'submit_answer',
      userId: 'u',
      requestId: 'a',
      sessionId: session.id,
      stepId: question.id,
      answer,
    });
    assert.equal(result.task?.reason, 'completed');
    assert.equal(business.context.getSubmission('u', session.id, question.id)?.answer, answer);
  });
}

test('projection rehydrates current body after its complete tool group is trimmed', () => {
  const business = createLearningFake();
  const session = business.sessions.start({
    userId: 'u',
    topicId: 'agent',
    originalRequest: 'Agent',
    availableMinutes: 20,
    goal: 'Learn',
    operationId: 's',
  });
  const content = 'CURRENT_BODY';
  const step = business.steps.append({
    userId: 'u',
    sessionId: session.id,
    operationId: 'e',
    sequence: 0,
    kind: 'explanation',
    content,
    references: [demoEvidence],
  });
  const messages: TaskMessage[] = [
    { role: 'user', text: 'continue' },
    {
      role: 'assistant',
      action: {
        kind: 'tools',
        calls: [
          { callId: 'save', name: 'save_step', arguments: { content, padding: 'x'.repeat(8000) } },
        ],
      },
    },
    {
      role: 'tool',
      observation: {
        callId: 'save',
        toolName: 'save_step',
        round: 1,
        validation: 'passed',
        result: { status: 'success', data: jsonData(step) },
        elapsedMs: 0,
        inputSummary: '',
        outputSummary: '',
      },
    },
    { role: 'assistant', action: { kind: 'final', text: 'recent' } },
  ];
  const facts = snapshotFacts(business.context.getSession('u', session.id));
  const state: RuntimeTaskState = {
    input: {
      taskId: 't',
      scope: { userId: 'u', sessionId: session.id, requestId: 'r', action: 'continue' },
      text: 'continue',
      facts,
    },
    facts,
    messages,
    round: 2,
    terminationReason: null,
  };
  const built = createContextBuilder({
    totalTokens: 5000,
    outputTokens: 0,
    protocolTokens: 0,
    project: projectLearningContext,
  })({ ...state, input: { ...state.input, fragments: learningFragments(state) } }, []);
  assert.equal(built.messages.length, 2);
  assert.equal(
    (built.facts!.data as { currentStep: { content: string } }).currentStep.content,
    content,
  );
  assert.equal(messages.length, 4);
  assert.match(JSON.stringify(messages), /padding/);
});

test('conflicting evidence identities reject instead of silently replacing historical sources', () => {
  assert.throws(
    () => uniqueEvidence([demoEvidence, { ...demoEvidence, text: 'different' }]),
    /Conflicting/,
  );
  const context: ContextSnapshot = {
    system: '',
    tools: [],
    messages: [],
    fragments: [
      {
        id: demoEvidenceId,
        source: 'evidence',
        data: jsonData({ ...demoEvidence, evidenceId: demoEvidenceId }),
      },
      {
        id: demoEvidenceId,
        source: 'evidence',
        data: jsonData({ ...demoEvidence, evidenceId: demoEvidenceId, location: { start: 999 } }),
      },
    ],
  };
  assert.throws(() => projectLearningContext(context), /Conflicting/);
});

test('required assessment source remains whole and can reject an undersized window', () => {
  const state: RuntimeTaskState = {
    input: {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'submit_answer' },
      text: 'answer',
      fragments: [
        {
          id: demoEvidenceId,
          source: 'evidence',
          required: true,
          data: jsonData({ ...demoEvidence, evidenceId: demoEvidenceId, text: 'r'.repeat(9000) }),
        },
      ],
    },
    round: 1,
    messages: [{ role: 'user', text: 'answer' }],
    terminationReason: null,
  };
  assert.throws(
    () =>
      createContextBuilder({
        totalTokens: 5000,
        outputTokens: 0,
        protocolTokens: 0,
        project: projectLearningContext,
      })(state, []),
    ContextOverflow,
  );
});
