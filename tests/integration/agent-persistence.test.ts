import { configuredContext } from '../../src/bootstrap/agent/counting/configured-counter.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { createAgentBusiness } from '../../src/bootstrap/agent/business-adapter.js';
import { createLearningRunner } from '../../src/agent/learning/learning-task.js';
import type { AgentEvent, Model } from '../../src/agent/contracts.js';
import { createLearningScript } from '../../fixtures/agent/scenarios.js';
import { createChatModel } from '../../src/infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../src/infrastructure/models/langchain/model.js';
import { createManualEngine } from '../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../src/agent/engines/langchain/engine.js';
import { loadModelConfig } from '../../src/infrastructure/models/model-config.js';
import { contextBudget } from '../../src/agent/context/budget.js';
import {
  persistentSource,
  persistentUser,
  publishAgentFixture,
} from '../../scripts/support/agent/persistent-fixture.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-m4-'));
  const config = loadConfig({
    STUDY_DATABASE_PATH: join(directory, 'learning.sqlite'),
    STUDY_RAW_FILES_PATH: join(directory, 'raw'),
  });
  const open = () => openBusinessSystem({ config, sources: [persistentSource] });
  const system = open();
  publishAgentFixture(system);
  return { system, open, directory };
}
function start() {
  return {
    action: 'start' as const,
    userId: persistentUser,
    requestId: randomUUID(),
    topic: 'Agent',
    availableMinutes: 20,
    goal: 'Learn tools',
  };
}

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: native wire budgeting preserves a long SQLite learning and evaluation cycle`, async () => {
    const f = fixture();
    const system = f.system;
    try {
      const evidence = system.knowledge.query.query({
        requestId: 'inspect',
        query: 'Agent',
        intent: 'learning',
        count: 3,
      }).evidence[0]!;
      const evidenceIds = [evidence.documentVersionId + ':' + evidence.chunkId];
      const explanation = 'LONG_EXPLANATION_' + 'x'.repeat(1800);
      const question = 'ORIGINAL_QUESTION_' + 'q'.repeat(700);
      const answer = 'ORIGINAL_ANSWER_' + 'a'.repeat(700);
      const feedback = 'ORIGINAL_FEEDBACK_' + 'f'.repeat(400);
      const sequence = [
        { name: 'search_evidence', args: { query: 'Agent', count: 3 } },
        { name: 'save_step', args: { kind: 'explanation', content: explanation, evidenceIds } },
        {
          name: 'save_step',
          args: { kind: 'question', content: question, assessmentLevel: 1, evidenceIds },
        },
        { name: 'submit_evaluation', args: { result: 'correct', feedback } },
        {
          name: 'save_step',
          args: { kind: 'question', content: 'Next question?', assessmentLevel: 1, evidenceIds },
        },
      ];
      let requests = 0;
      const events: AgentEvent[] = [];
      const wireSizes: number[] = [];
      const config = loadModelConfig();
      const context = configuredContext(config);
      const options = {
        environment: { [config.apiKeyEnv]: 'test-only' },
        fetch: (async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          const visible = JSON.stringify(body.messages);
          const cost = contextBudget(context).requestCost(body.messages, body.tools ?? []);
          wireSizes.push(cost);
          assert.ok(cost <= contextBudget(context).inputLimit);
          if (requests === 2) {
            assert.equal(visible.split(explanation).length - 1, 1);
          }
          if (requests === 3) {
            assert.equal(visible.split(question).length - 1, 1);
            assert.equal(visible.split(answer).length - 1, 1);
          }
          const next = sequence[requests++];
          assert.ok(next);
          return new Response(
            'data: ' +
              JSON.stringify({
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: 'assistant',
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call-' + requests,
                          type: 'function',
                          function: { name: next.name, arguments: JSON.stringify(next.args) },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }) +
              '\n\ndata: [DONE]\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        }) as typeof fetch,
      };
      const engine =
        name === 'manual'
          ? createManualEngine(createChatModel(config, options))
          : createLangChainEngine(createLangChainChatModel(config, options));
      const runner = createLearningRunner({
        business: createAgentBusiness(system),
        engine,
        context,
        events: (event) => events.push(event),
      });
      const started = await runner.run(start());
      assert.equal(started.task?.reason, 'completed');
      const original = started.snapshot!.currentStep!;
      assert.equal(original.content, question);
      assert.deepEqual(original.references, [evidence]);
      const completed = await runner.run({
        action: 'submit_answer',
        userId: persistentUser,
        requestId: randomUUID(),
        sessionId: started.snapshot!.session.id,
        stepId: original.id,
        answer,
      });
      assert.equal(completed.task?.reason, 'completed');
      const submission = system.learning.context.getSubmission(
        persistentUser,
        started.snapshot!.session.id,
        original.id,
      )!;
      assert.equal(submission.answer, answer);
      assert.match(JSON.stringify(submission), /ORIGINAL_FEEDBACK_/);
      assert.equal(requests, 5);
      const checked = events.filter(
        (event) => event.type === 'model_request' && event.diagnostic.outcome === 'checked',
      );
      assert.deepEqual(
        checked.map((event) =>
          event.type === 'model_request' ? event.diagnostic.budget.estimatedInput : 0,
        ),
        wireSizes,
      );
      console.log(`${name} final input estimates (tokens): ${wireSizes.join(', ')}`);
    } finally {
      await system.close();
    }
  });
}

test('Agent persists a question, restores in another process, settles once and retains old evidence', async () => {
  const fixtureData = fixture();
  let system = fixtureData.system;
  try {
    const port = createAgentBusiness(system);
    assert.deepEqual(Object.keys(port).sort(), [
      'completion',
      'context',
      'knowledge',
      'sessions',
      'steps',
      'topics',
    ]);
    assert.deepEqual(Object.keys(port.topics).sort(), ['get', 'list', 'resolve']);
    const events: AgentEvent[] = [];
    const runner = createLearningRunner({
      business: port,
      model: createLearningScript(),
      events: (event) => events.push(event),
    });
    const started = await runner.run(start());
    assert.equal(started.task?.reason, 'completed');
    const sessionId = started.snapshot!.session.id;
    const original = started.snapshot!.currentStep!;
    assert.equal(original.status, 'awaiting_answer');
    assert.equal(events.filter((event) => event.type === 'step_saved').length, 1);
    await runner.run({
      action: 'interrupt',
      userId: persistentUser,
      requestId: randomUUID(),
      sessionId,
    });
    await system.close();

    const restoredOutput = execFileSync(
      process.execPath,
      [
        'dist/scripts/demo/agent/agent-learning-demo.js',
        '--dir',
        fixtureData.directory,
        'resume',
        sessionId,
      ],
      { encoding: 'utf8' },
    );
    assert.ok(restoredOutput.includes(original.id));
    assert.ok(restoredOutput.includes('awaiting_answer'));
    system = fixtureData.open();
    const restored = system.learning.context.getSession(persistentUser, sessionId);
    assert.deepEqual(restored.currentStep, original);
    publishAgentFixture(system, 2);
    const currentQuery = system.knowledge.query.query({
      requestId: randomUUID(),
      query: 'Agent',
      intent: 'learning',
      count: 1,
    });
    assert.equal(currentQuery.status, 'found');
    assert.notEqual(
      currentQuery.evidence[0]!.documentVersionId,
      original.references[0]!.documentVersionId,
    );
    const next = createLearningRunner({
      business: createAgentBusiness(system),
      model: createLearningScript(),
    });
    const answer = {
      action: 'submit_answer' as const,
      userId: persistentUser,
      requestId: randomUUID(),
      sessionId,
      stepId: original.id,
      answer: 'Runtime\n  executes tools.',
    };
    const finished = await next.run(answer);
    assert.equal(finished.snapshot?.session.status, 'completed');
    assert.equal(finished.snapshot?.completion?.levelAfter, 1);
    const replay = await next.run({ ...answer, requestId: randomUUID() });
    assert.equal(replay.status, 'display');
    assert.deepEqual(replay.snapshot?.completion, finished.snapshot?.completion);
    assert.equal(
      (await next.run({ ...answer, requestId: randomUUID(), answer: 'Changed' })).status,
      'conflict',
    );
    assert.deepEqual(
      system.learning.completion.complete({
        userId: persistentUser,
        sessionId,
        operationId: randomUUID(),
      }),
      finished.snapshot!.completion,
    );
    await system.close();
    system = fixtureData.open();
    const saved = system.learning.context.getSteps(persistentUser, sessionId, {
      offset: 0,
      limit: 100,
    });
    assert.equal(saved.steps.length, 2);
    assert.deepEqual(saved.steps[0]!.references, original.references);
    assert.equal(
      system.learning.context.getSubmission(persistentUser, sessionId, original.id)!.answer,
      answer.answer,
    );
  } finally {
    await system.close();
  }
});

test('committed evaluation survives a lost tool response and failed next model round', async () => {
  const { system } = fixture();
  try {
    const business = createAgentBusiness(system);
    const started = await createLearningRunner({ business, model: createLearningScript() }).run(
      start(),
    );
    const snapshot = started.snapshot!;
    const failingBusiness = {
      ...business,
      steps: {
        ...business.steps,
        submit(input: Parameters<typeof business.steps.submit>[0]) {
          business.steps.submit(input);
          throw new Error('Simulated response loss after commit');
        },
      },
    };
    let calls = 0;
    const model: Model = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'evaluation',
              name: 'submit_evaluation',
              arguments: { result: 'correct', feedback: 'Saved feedback' },
            },
          ],
        };
      }
      throw new Error('Simulated model failure');
    };
    const input = {
      action: 'submit_answer' as const,
      userId: persistentUser,
      requestId: randomUUID(),
      sessionId: snapshot.session.id,
      stepId: snapshot.currentStep!.id,
      answer: 'Original answer',
    };
    const result = await createLearningRunner({ business: failingBusiness, model }).run(input);
    assert.equal(result.task?.reason, 'model_error');
    assert.equal(
      business.context.getSubmission(persistentUser, input.sessionId, input.stepId)?.evaluation
        .feedback,
      'Saved feedback',
    );
    assert.equal(result.snapshot?.mastery, null);
    const noModel: Model = async () => {
      throw new Error('Must not evaluate again');
    };
    assert.equal(
      (
        await createLearningRunner({ business, model: noModel }).run({
          ...input,
          requestId: randomUUID(),
        })
      ).status,
      'display',
    );
    assert.equal(
      system.learning.context.getSteps(persistentUser, input.sessionId, { offset: 0, limit: 100 })
        .steps.length,
      1,
    );
  } finally {
    await system.close();
  }
});

test('real reference validator rejects forged retrieved text; empty retrieval saves no step', async () => {
  const { system } = fixture();
  try {
    const business = createAgentBusiness(system);
    const forged = {
      ...business,
      knowledge: {
        query(input: Parameters<typeof business.knowledge.query>[0]) {
          const result = business.knowledge.query(input);
          if (result.status === 'found') {
            return {
              ...result,
              evidence: [{ ...result.evidence[0], text: 'Forged text' }] as const,
            };
          }
          return result;
        },
      },
    };
    const rejected = await createLearningRunner({
      business: forged,
      model: createLearningScript(),
    }).run(start());
    assert.notEqual(rejected.task?.reason, 'completed');
    assert.equal(rejected.snapshot?.nextSequence, 0);
    const empty = {
      ...business,
      knowledge: {
        query(input: Parameters<typeof business.knowledge.query>[0]) {
          return business.knowledge.query({ ...input, query: 'nonexistentxyz' });
        },
      },
    };
    const result = await createLearningRunner({
      business: empty,
      model: createLearningScript(),
    }).run(start());
    assert.equal(result.task?.reason, 'no_evidence');
    assert.equal(result.snapshot?.nextSequence, 0);
  } finally {
    await system.close();
  }
});
