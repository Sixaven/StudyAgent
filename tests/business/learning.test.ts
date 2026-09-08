import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { BusinessError, utcTimestamp } from '../../src/business/shared/contracts.js';
import type { AssessmentLevel, Evaluation } from '../../src/business/learning/domain/models.js';
import type { Evidence } from '../../src/business/knowledge/domain/models.js';
import { createLearningServices, openBusiness } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { SqliteLearningStore } from '../../src/infrastructure/sqlite/learning/learning-store.js';
import { SqliteTopicStore } from '../../src/infrastructure/sqlite/learning/topic-store.js';
import { decideMastery } from '../../src/business/learning/policies/mastery-policy.js';
import { decideReview } from '../../src/business/learning/policies/review-policy.js';
import {
  loadTopicCatalog,
  parseTopicCatalog,
  prepareTopicCatalog,
} from '../../src/bootstrap/learning/catalog.js';

const at = utcTimestamp('2026-09-05T10:00:00.000Z');
const scope = {
  userId: 'user',
  topicId: 'mcp',
};
const correct: Evaluation = {
  result: 'correct',
  feedback: 'Correct explanation',
};
const evidence: Evidence = {
  documentVersionId: 'doc-v1',
  chunkId: 'chunk-1',
  text: 'Evidence text',
  title: 'Source',
  sourceType: 'official_documentation',
  publishedAt: null,
  originalUrl: 'https://example.org/source',
  location: {
    sectionPath: ['Introduction'],
    start: 0,
    end: 13,
  },
};
const errorCode = (code: string) => (error: unknown) =>
  error instanceof BusinessError && error.code === code;

function fixture(path = ':memory:') {
  let id = 0;
  let operation = 0;
  let current = at;
  const db = new SqliteDatabase(path);

  migrate(db);

  const store = new SqliteLearningStore(db);
  const app = createLearningServices(store, new SqliteTopicStore(db), {
    clock: {
      now: () => current,
    },
    ids: {
      next: () => `id-${String(++id).padStart(5, '0')}`,
    },
  });

  app.topics.create({
    id: 'mcp',
    name: 'MCP',
    aliases: ['模型上下文协议'],
    parentId: null,
  });

  const op = () => `op-${++operation}`;
  const start = () =>
    app.sessions.start({
      ...scope,
      originalRequest: 'Learn MCP',
      availableMinutes: 30,
      goal: 'Understand MCP',
      operationId: op(),
    });
  const append = (sessionId: string, level: AssessmentLevel = 2) =>
    app.steps.append({
      userId: 'user',
      sessionId,
      operationId: op(),
      sequence: app.context.getSession('user', sessionId).nextSequence,
      kind: 'question',
      assessmentLevel: level,
      content: 'Explain MCP',
      references: [structuredClone(evidence)],
    });
  const answer = (sessionId: string, stepId: string, evaluation = correct) =>
    app.steps.submit({
      userId: 'user',
      sessionId,
      stepId,
      operationId: op(),
      answer: 'My answer',
      evaluation,
    });
  const complete = (sessionId: string) =>
    app.completion.complete({
      userId: 'user',
      sessionId,
      operationId: op(),
    });

  return {
    db,
    store,
    app,
    op,
    start,
    append,
    answer,
    complete,
    time: (value: string) => {
      current = utcTimestamp(value);
    },
  };
}

test('mastery cap and fixed review intervals for all levels', () => {
  for (const level of [0, 1, 2, 3, 4] as const) {
    assert.equal(
      decideMastery(level, {
        count: 1,
        highestCorrectLevel: 4,
        needsConsolidation: false,
      }).level,
      Math.min(4, level + 1),
    );
    assert.equal(
      decideMastery(level, {
        count: 1,
        highestCorrectLevel: null,
        needsConsolidation: true,
      }).level,
      level,
    );
  }
  assert.equal(
    decideMastery(3, {
      count: 1,
      highestCorrectLevel: 1,
      needsConsolidation: false,
    }).level,
    3,
  );

  for (const [level, days] of [
    [1, 2],
    [2, 5],
    [3, 10],
    [4, 21],
  ] as const) {
    const result = decideReview({
      level,
      evaluation: {
        count: 1,
        highestCorrectLevel: level,
        needsConsolidation: false,
      },
      completedAt: at,
      hasPreviousCompletion: false,
      pendingDueAt: null,
    });

    assert.equal(Date.parse(result.dueAt) - Date.parse(at), days * 86400000);
  }
});

test('complete learning loop with mixed evaluations and idempotent settlement', () => {
  const f = fixture();

  try {
    const session = f.start();
    const mechanismStep = f.append(session.id, 2);

    f.answer(session.id, mechanismStep.id);

    const practiceStep = f.append(session.id, 3);

    f.answer(session.id, practiceStep.id, {
      result: 'partial',
      feedback: 'Missing trade-offs',
    });

    const result = f.complete(session.id);

    assert.equal(result.levelBefore, 0);
    assert.equal(result.levelAfter, 1);
    assert.equal(result.reviewDueAt, '2026-09-06T10:00:00.000Z');
    assert.deepEqual(f.complete(session.id), result);
    assert.equal(f.app.context.getProfile(scope).masteryChanges.length, 1);
    assert.equal(f.app.context.pendingReviews('user').length, 1);
    assert.equal(f.store.getStateVersion(scope), result.stateVersion);
    assert.equal(
      f.app.context.getSession('user', session.id).currentStep?.references[0]?.documentVersionId,
      'doc-v1',
    );
    assert.equal(
      f.app.sessions.resume({
        userId: 'user',
        sessionId: session.id,
        operationId: f.op(),
      }).status,
      'completed',
    );
    assert.equal(f.store.getStateVersion(scope), result.stateVersion);
    assert.notEqual(f.start().id, session.id);
    assert.throws(() => f.append(session.id), errorCode('conflict'));
  } finally {
    f.db.close();
  }
});

test('operation identity, exact answer conflicts and invalid evaluations', () => {
  const f = fixture();

  try {
    const input = {
      ...scope,
      originalRequest: 'MCP',
      availableMinutes: 30,
      goal: 'Learn',
      operationId: 'start',
    };
    const session = f.app.sessions.start(input);

    assert.deepEqual(f.app.sessions.start(input), session);
    assert.throws(
      () =>
        f.app.sessions.start({
          ...input,
          availableMinutes: 20,
        }),
      errorCode('conflict'),
    );

    const step = f.append(session.id);
    const version = f.store.getStateVersion(scope);

    assert.throws(() => f.complete(session.id), errorCode('conflict'));
    assert.equal(f.store.getMastery(scope), null);
    assert.equal(f.store.getPendingReview(scope), null);
    assert.equal(f.store.getStateVersion(scope), version);

    const submission = {
      userId: 'user',
      sessionId: session.id,
      stepId: step.id,
      answer: ' Answer\n',
      evaluation: correct,
      operationId: 'answer',
    };

    assert.throws(
      () =>
        f.app.steps.submit({
          ...submission,
          evaluation: {
            result: 'bad',
            feedback: 'bad',
          } as unknown as Evaluation,
        }),
      errorCode('invalid_input'),
    );

    const saved = f.app.steps.submit(submission);

    assert.deepEqual(f.app.steps.submit(submission), saved);
    assert.deepEqual(
      f.app.steps.submit({
        ...submission,
        operationId: f.op(),
        evaluation: {
          result: 'incorrect',
          feedback: 'Must not replace',
        },
      }),
      saved,
    );
    assert.equal(
      f.app.context.getSubmission('user', session.id, step.id)?.evaluation.result,
      'correct',
    );
    assert.throws(
      () =>
        f.app.steps.submit({
          ...submission,
          operationId: f.op(),
          answer: 'Answer',
        }),
      errorCode('conflict'),
    );
    assert.throws(
      () =>
        f.app.steps.submit({
          ...submission,
          evaluation: {
            result: 'partial',
            feedback: 'Changed',
          },
        }),
      errorCode('conflict'),
    );
    assert.throws(
      () =>
        f.app.steps.append({
          userId: 'user',
          sessionId: session.id,
          sequence: 9,
          kind: 'summary',
          content: 'Summary',
          references: [],
          operationId: f.op(),
        }),
      errorCode('conflict'),
    );
  } finally {
    f.db.close();
  }
});

test('interrupt and failure recover the original question, not partial generation', () => {
  const f = fixture();

  try {
    const session = f.start();
    const step = f.append(session.id);

    f.app.sessions.interrupt({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    assert.throws(() => f.answer(session.id, step.id), errorCode('conflict'));
    assert.equal(
      f.app.sessions.resume({
        userId: 'user',
        sessionId: session.id,
        operationId: f.op(),
      }).status,
      'awaiting_answer',
    );
    assert.equal(f.app.context.getSession('user', session.id).currentStep?.id, step.id);
    f.app.sessions.fail({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    assert.equal(f.store.getMastery(scope), null);
    assert.equal(f.store.getPendingReview(scope), null);
    f.app.sessions.resume({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    f.answer(session.id, step.id);
    f.app.sessions.fail({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    assert.equal(
      f.app.sessions.resume({
        userId: 'user',
        sessionId: session.id,
        operationId: f.op(),
      }).status,
      'in_progress',
    );
    f.complete(session.id);
    assert.throws(
      () =>
        f.app.sessions.interrupt({
          userId: 'user',
          sessionId: session.id,
          operationId: f.op(),
        }),
      errorCode('conflict'),
    );
  } finally {
    f.db.close();
  }
});

test('reviews reuse linked sessions and preserve overdue dates when there is no evaluation', () => {
  const f = fixture();

  try {
    const first = f.complete(f.start().id);

    assert.equal(first.levelAfter, 0);
    assert.equal(first.reviewDueAt, '2026-09-06T10:00:00.000Z');

    const input = {
      userId: 'user',
      reviewTaskId: first.reviewTaskId!,
      originalRequest: 'Review',
      availableMinutes: 20,
      goal: 'Recall',
      operationId: f.op(),
    };
    const review = f.app.reviews.start(input);

    assert.deepEqual(
      f.app.reviews.start({
        ...input,
        operationId: f.op(),
      }),
      review,
    );
    assert.equal(f.start().id, review.id);
    f.time('2026-09-10T10:00:00.000Z');

    const done = f.complete(review.id);

    assert.equal(done.reviewDueAt, first.reviewDueAt);
    assert.notEqual(done.reviewTaskId, first.reviewTaskId);
    assert.equal(f.store.getReviewTask('user', first.reviewTaskId!)?.status, 'completed');
    assert.equal(
      f.store.listReviewHistory(scope, {
        limit: 20,
      })[0]?.reason,
      'completed',
    );
    assert.equal(f.app.context.pendingReviews('user').length, 1);
  } finally {
    f.db.close();
  }
});

test('skipping an active review interrupts it, releases the entry and preserves its cancelled history', () => {
  const f = fixture();

  try {
    const first = f.complete(f.start().id);
    const session = f.app.reviews.start({
      userId: 'user',
      reviewTaskId: first.reviewTaskId!,
      originalRequest: 'Review',
      availableMinutes: 20,
      goal: 'Recall',
      operationId: f.op(),
    });
    const step = f.append(session.id);
    const skip = {
      userId: 'user',
      reviewTaskId: first.reviewTaskId!,
      operationId: f.op(),
    };
    const result = f.app.reviews.skip(skip);

    assert.equal(result.status, 'cancelled');
    assert.deepEqual(
      f.app.reviews.skip({
        ...skip,
        operationId: f.op(),
      }),
      result,
    );
    assert.equal(f.store.getSession('user', session.id)?.status, 'interrupted');
    assert.equal(f.store.getPendingReview(scope), null);
    assert.equal(
      f.store.listReviewHistory(scope, {
        limit: 20,
      }).length,
      1,
    );
    assert.notEqual(f.start().id, session.id);
    f.app.sessions.resume({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    f.answer(session.id, step.id);
    f.complete(session.id);
    assert.equal(f.store.getReviewTask('user', first.reviewTaskId!)?.status, 'cancelled');
    assert.equal(f.store.getReviewTermination('user', first.reviewTaskId!)?.reason, 'user_skipped');
    assert.equal(f.app.context.pendingReviews('user').length, 1);
  } finally {
    f.db.close();
  }
});

test('ordinary learning replaces a pending task; no evaluation preserves it or fills a missing one', () => {
  const f = fixture();

  try {
    const first = f.complete(f.start().id);

    assert.equal(f.complete(f.start().id).reviewTaskId, first.reviewTaskId);
    assert.equal(
      f.store.listReviewHistory(scope, {
        limit: 20,
      }).length,
      0,
    );

    const session = f.start();
    const step = f.append(session.id);

    f.answer(session.id, step.id);

    const next = f.complete(session.id);

    assert.notEqual(next.reviewTaskId, first.reviewTaskId);
    assert.equal(f.store.getReviewTermination('user', first.reviewTaskId!)?.reason, 'superseded');
    f.app.reviews.skip({
      userId: 'user',
      reviewTaskId: next.reviewTaskId!,
      operationId: f.op(),
    });
    f.time('2026-09-20T00:00:00.000Z');
    assert.equal(f.complete(f.start().id).reviewDueAt, '2026-09-21T00:00:00.000Z');
  } finally {
    f.db.close();
  }
});

test('failure at final settlement write rolls back every earlier mutation and operation record', () => {
  const f = fixture();

  try {
    f.complete(f.start().id);

    const session = f.start();
    const step = f.append(session.id);

    f.answer(session.id, step.id);

    const before = f.app.context.getProfile(scope);

    f.db.connection.exec(
      "CREATE TRIGGER fail_completion BEFORE INSERT ON completion_results BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
    );

    const input = {
      userId: 'user',
      sessionId: session.id,
      operationId: 'finish',
    };

    assert.throws(() => f.app.completion.complete(input), errorCode('conflict'));
    assert.deepEqual(f.app.context.getProfile(scope), before);
    assert.equal(f.store.getCompletion('user', session.id), null);
    assert.equal(
      f.store.getOperation({
        userId: 'user',
        resourceId: session.id,
        action: 'complete_session',
        operationId: 'finish',
      }),
      null,
    );
    f.db.connection.exec('DROP TRIGGER fail_completion');
    assert.equal(f.app.completion.complete(input).levelAfter, 1);
  } finally {
    f.db.close();
  }
});

test('topic ambiguity, ownership isolation and bounded reads', () => {
  const f = fixture();

  try {
    assert.equal(f.app.topics.resolve('mCp').id, 'mcp');
    assert.equal(f.app.topics.resolve('模型上下文协议').id, 'mcp');
    assert.throws(() => f.app.topics.resolve('unknown'), errorCode('not_found'));
    f.app.topics.create({
      id: 'other',
      name: 'Other',
      aliases: ['模型上下文协议'],
      parentId: 'mcp',
    });
    assert.throws(() => f.app.topics.resolve('模型上下文协议'), errorCode('conflict'));

    const session = f.start();
    const step = f.append(session.id);

    assert.throws(() => f.app.context.getSession('stranger', session.id), errorCode('not_found'));
    assert.throws(
      () =>
        f.app.steps.submit({
          userId: 'stranger',
          sessionId: session.id,
          stepId: step.id,
          operationId: f.op(),
          answer: 'x',
          evaluation: correct,
        }),
      errorCode('not_found'),
    );
    assert.throws(
      () =>
        f.app.context.getProfile(scope, {
          limit: 1000,
        }),
      errorCode('invalid_input'),
    );
    assert.throws(
      () =>
        f.app.context.getSteps('user', session.id, {
          offset: 0,
          limit: 0,
        }),
      errorCode('invalid_input'),
    );
    assert.deepEqual(
      f.app.context.getProfile({
        ...scope,
        userId: 'stranger',
      }).sessions,
      [],
    );
    assert.equal(
      f.app.context.getSteps('user', session.id, {
        offset: 0,
        limit: 1,
      }).steps.length,
      1,
    );
  } finally {
    f.db.close();
  }
});

test('database constraints reject duplicate pending reviews, steps and stale writes', () => {
  const f = fixture();

  try {
    const session = f.start();
    const step = f.append(session.id);

    f.answer(session.id, step.id);
    assert.equal(
      f.store.transaction((transaction) =>
        transaction.replaceSession(
          {
            ...session,
            version: 2,
          },
          1,
        ),
      ),
      false,
    );
    assert.throws(
      () =>
        f.store.transaction((transaction) =>
          transaction.insertStep('stranger', {
            ...step,
            id: 'bad',
          }),
        ),
      errorCode('conflict'),
    );

    const result = f.complete(session.id);
    const pending = f.store.getReviewTask('user', result.reviewTaskId!)!;

    assert.throws(
      () =>
        f.store.transaction((transaction) =>
          transaction.insertReview({
            ...pending,
            id: 'duplicate',
          }),
        ),
      errorCode('conflict'),
    );
    assert.throws(
      () =>
        f.store.transaction((transaction) =>
          transaction.insertStep('user', {
            ...step,
            id: 'duplicate-step',
          }),
        ),
      errorCode('conflict'),
    );
  } finally {
    f.db.close();
  }
});

test('reopen disk database restores question, citations, exact answers and replay results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studyagent-m2-'));
  const path = join(dir, 'learning.sqlite');
  const f = fixture(path);
  let reopened: ReturnType<typeof openBusiness> | undefined;

  try {
    const session = f.start();
    const step = f.append(session.id);

    f.app.sessions.interrupt({
      userId: 'user',
      sessionId: session.id,
      operationId: f.op(),
    });
    f.db.close();
    reopened = openBusiness({
      config: loadConfig({
        STUDY_DATABASE_PATH: path,
      }),
      clock: {
        now: () => at,
      },
    });
    assert.equal(
      reopened.sessions.resume({
        userId: 'user',
        sessionId: session.id,
        operationId: 'resume-restart',
      }).status,
      'awaiting_answer',
    );
    assert.deepEqual(reopened.context.getSession('user', session.id).currentStep?.references, [
      evidence,
    ]);

    const input = {
      userId: 'user',
      sessionId: session.id,
      stepId: step.id,
      operationId: 'answer-restart',
      answer: 'Exact\n  answer',
      evaluation: correct,
    };
    const saved = reopened.steps.submit(input);
    const result = reopened.completion.complete({
      userId: 'user',
      sessionId: session.id,
      operationId: 'complete-restart',
    });

    reopened.close();
    reopened = openBusiness({
      config: loadConfig({
        STUDY_DATABASE_PATH: path,
      }),
    });
    assert.deepEqual(reopened.steps.submit(input), saved);
    assert.deepEqual(
      reopened.completion.complete({
        userId: 'user',
        sessionId: session.id,
        operationId: 'another-complete',
      }),
      result,
    );
    assert.equal(reopened.context.getProfile(scope).masteryChanges.length, 1);
  } finally {
    f.db.close();
    reopened?.close();
    rmSync(dir, {
      recursive: true,
      force: true,
    });
  }
});

test('concurrent connections settle one session once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studyagent-m2-concurrency-'));
  const path = join(dir, 'learning.sqlite');
  const f = fixture(path);
  const workers: Worker[] = [];

  try {
    const session = f.start();
    const step = f.append(session.id);

    f.answer(session.id, step.id);

    const results = await Promise.all(
      [1, 2].map(
        (index) =>
          new Promise<unknown>((resolve, reject) => {
            const w = new Worker(new URL('../support/complete-worker.js', import.meta.url), {
              workerData: {
                path,
                sessionId: session.id,
                index,
              },
            });

            workers.push(w);
            w.once('message', resolve);
            w.once('error', reject);
            w.once('exit', (code) => {
              if (code !== 0) {
                reject(new Error(`Worker exited ${code}`));
              }
            });
          }),
      ),
    );

    assert.deepEqual(results[0], results[1]);
    assert.equal(f.app.context.getProfile(scope).masteryChanges.length, 1);
    assert.equal(f.app.context.pendingReviews('user').length, 1);
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
    f.db.close();
    rmSync(dir, {
      recursive: true,
      force: true,
    });
  }
});

test('closed storage produces a safe unavailable error', () => {
  const f = fixture();
  const session = f.start();

  f.db.close();
  assert.throws(() => f.app.context.getSession('user', session.id), errorCode('unavailable'));
});

test('topic preparation is explicit, collision-safe and preserves learning identity', () => {
  const f = fixture();
  try {
    const topics = f.app.topics;
    const session = f.start();
    const before = f.app.context.getSession('user', session.id);
    const original = topics.get('mcp');
    assert.equal(topics.prepare(original), 'unchanged');
    const changed = { ...original, name: 'MCP Protocol', aliases: ['MCP', '模型上下文协议'] };
    assert.throws(() => topics.prepare(changed), errorCode('conflict'));
    assert.deepEqual(topics.get('mcp'), original);
    assert.equal(topics.prepare(changed, true), 'updated');
    assert.equal(topics.resolve(' ｍｃｐ ').id, 'mcp');
    assert.deepEqual(f.app.context.getSession('user', session.id), before);
    assert.equal(
      topics.prepare({ ...changed, aliases: [...changed.aliases].reverse() }),
      'unchanged',
    );

    assert.equal(
      topics.prepare({ id: 'other', name: 'Other', aliases: ['Alias'], parentId: null }),
      'created',
    );
    for (const bad of [
      { ...changed, name: 'Alias' },
      { ...changed, aliases: ['Other'] },
      { ...changed, aliases: ['MCP', ' mcp '] },
      { ...changed, parentId: 'other' },
    ]) {
      assert.throws(() => topics.prepare(bad, true));
      assert.deepEqual(topics.get('mcp'), changed);
    }
    assert.throws(() => topics.prepare({ ...changed, id: 'duplicate' }), errorCode('conflict'));
    assert.throws(() => topics.resolve('MCP的原理'), errorCode('not_found'));

    // Legacy ambiguity remains explicit; maintenance does not silently merge old topics.
    topics.create({ id: 'legacy', name: 'Legacy', aliases: ['MCP'], parentId: null });
    assert.throws(() => topics.resolve('MCP'), errorCode('conflict'));
    assert.throws(() => topics.prepare(changed, true), errorCode('conflict'));
  } finally {
    f.db.close();
  }
});

test('topic metadata and aliases roll back together when an alias write fails', () => {
  const f = fixture();
  try {
    const original = f.app.topics.get('mcp');
    f.db.connection.exec(`CREATE TEMP TRIGGER reject_alias BEFORE INSERT ON topic_aliases
      WHEN NEW.alias = 'Rejected' BEGIN SELECT RAISE(ABORT, 'injected'); END;`);
    assert.throws(() =>
      f.app.topics.prepare({ ...original, name: 'Renamed', aliases: ['Rejected'] }, true),
    );
    assert.deepEqual(f.app.topics.get('mcp'), original);
  } finally {
    f.db.close();
  }
});

test('topic catalog is bounded, deterministic, validates before preparing and preserves unlisted topics', () => {
  const f = fixture();
  try {
    const catalog = loadTopicCatalog();
    // Existing demo ID and metadata are intentionally compatible with the default catalog.
    const agent = catalog.find((topic) => topic.id === 'agent-m4-topic')!;
    assert.equal(f.app.topics.prepare(agent), 'created');
    assert.deepEqual(prepareTopicCatalog(f.app.topics, [agent]), [
      { id: agent.id, status: 'unchanged' },
    ]);
    assert.equal(f.app.topics.get('mcp').name, 'MCP');
    const first = f.app.topics.list({ limit: 1 });
    assert.equal(first.topics[0]!.id, 'agent-m4-topic');
    assert.equal(first.nextAfterId, 'agent-m4-topic');
    const second = f.app.topics.list({ afterId: first.nextAfterId!, limit: 1 });
    assert.equal(second.topics[0]!.id, 'mcp');
    assert.equal(second.nextAfterId, null);
    assert.deepEqual(f.app.topics.list({ afterId: 'z' }).topics, []);
    for (const limit of [0, 101, 1.5, NaN]) {
      assert.throws(() => f.app.topics.list({ limit }), errorCode('invalid_input'));
    }
    assert.throws(() => f.app.topics.list({ afterId: '' }), errorCode('invalid_input'));
    assert.throws(() => parseTopicCatalog([...catalog, agent]), /duplicate/i);
    assert.throws(() => parseTopicCatalog([{ ...agent, extra: true }]), /Invalid/);
    assert.throws(() => parseTopicCatalog([{ ...agent, parentId: agent.id }]), /Cyclic/);
    assert.throws(() => parseTopicCatalog([agent, { ...agent, id: 'other' }]), /Ambiguous/);
    const parent = { id: 'parent', name: 'Parent', aliases: [], parentId: null };
    const child = { id: 'child', name: 'Child', aliases: [], parentId: 'parent' };
    assert.deepEqual(
      parseTopicCatalog([child, parent]).map((topic) => topic.id),
      ['parent', 'child'],
    );
    prepareTopicCatalog(f.app.topics, [child, parent]);
    assert.equal(f.app.topics.get('child').parentId, 'parent');
  } finally {
    f.db.close();
  }
});
