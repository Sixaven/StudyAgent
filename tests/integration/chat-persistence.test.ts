import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLearningServices, openBusiness } from '../../src/bootstrap/business.js';
import { createChat } from '../../src/bootstrap/chat/index.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { BusinessError } from '../../src/business/shared/contracts.js';
import type { Evidence } from '../../src/business/knowledge/domain/models.js';
import type { LearningWork } from '../../src/business/learning/ports/learning-unit-of-work.js';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate, migrations } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { SqliteLearningStore } from '../../src/infrastructure/sqlite/learning/learning-store.js';
import { SqliteTopicStore } from '../../src/infrastructure/sqlite/learning/topic-store.js';
import {
  acceptDemoMessage,
  DemoRequestParticipant,
} from '../../scripts/support/chat/acceptance-fixture.js';
import { runChatPersistenceDemo } from '../../scripts/demo/chat/persistence-demo.js';
import { SqliteKnowledgeStore } from '../../src/infrastructure/sqlite/knowledge/knowledge-store.js';
import { ReferenceService } from '../../src/business/knowledge/services/reference-service.js';
import { PublishService } from '../../src/business/knowledge/services/publish-service.js';
import { QueryService } from '../../src/business/knowledge/services/query-service.js';
import { normalizeDocument } from '../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../src/business/knowledge/processing/chunking.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';

const correct = { result: 'correct' as const, feedback: '已保存的评价' };
const errorCode = (code: string) => (error: unknown) =>
  error instanceof BusinessError && error.code === code;
const evidence: Evidence = {
  documentVersionId: 'old-v1',
  chunkId: 'old-chunk',
  text: 'Old source',
  title: 'Original',
  sourceType: 'official_documentation',
  publishedAt: null,
  originalUrl: 'https://example.org/old',
  location: { sectionPath: ['Section'], start: 0, end: 10 },
};

function fixture(t: TestContext, path = ':memory:') {
  const database = new SqliteDatabase(path);
  t.after(() => database.close());
  migrate(database);
  const core = createLearningServices(
    new SqliteLearningStore(database),
    new SqliteTopicStore(database),
  );
  const app = { ...core, ...createChat(database) };
  app.topics.create({ id: 'topic', name: 'Topic', parentId: null, aliases: [] });
  const chat = app.chat.getOrCreate('user');
  const scope = { userId: 'user', chatId: chat.id };
  const start = (operationId = 'start') =>
    app.sessions.start({
      userId: 'user',
      topicId: 'topic',
      originalRequest: 'Learn',
      availableMinutes: 20,
      goal: 'Learn',
      operationId,
    });
  return { database, app, scope, start };
}

test('independent messages preserve text, paginate stably, and reject changed operations and foreign scope', (t) => {
  const { app, scope } = fixture(t);
  const firstInput = {
    ...scope,
    operationId: '1',
    content: '  你好\r\n',
    requestId: 'r1',
    taskId: 't1',
  };
  const first = app.chat.appendUser(firstInput);
  assert.equal(first.content, firstInput.content);
  assert.deepEqual(app.chat.appendUser(firstInput), first);
  assert.throws(
    () => app.chat.appendUser({ ...firstInput, content: '你好' }),
    errorCode('conflict'),
  );
  for (let index = 2; index <= 5; index++) {
    app.chat.appendAssistant({
      ...scope,
      operationId: String(index),
      content: `reply ${index}`,
      references: [],
    });
  }
  const page = app.chat.getMessages({ ...scope, limit: 2 });
  assert.deepEqual(
    page.messages.map((message) => message.sequence),
    [4, 5],
  );
  assert.equal(page.nextBeforeSequence, 4);
  app.chat.appendUser({ ...scope, operationId: 'new', content: 'new' });
  const older = app.chat.getMessages({
    ...scope,
    limit: 2,
    beforeSequence: page.nextBeforeSequence!,
  });
  assert.deepEqual(
    older.messages.map((message) => message.sequence),
    [2, 3],
  );
  assert.equal(app.chat.getMessages({ ...scope, beforeSequence: 2 }).nextBeforeSequence, null);
  assert.throws(() => app.chat.getMessages({ ...scope, limit: 0 }), errorCode('invalid_input'));
  assert.throws(
    () => app.chat.getMessages({ ...scope, beforeSequence: 1.5 }),
    errorCode('invalid_input'),
  );
  assert.throws(() => app.chat.getMessages({ ...scope, userId: 'other' }), errorCode('not_found'));
  assert.throws(
    () => app.chat.appendUser({ ...scope, operationId: 'long', content: '😀'.repeat(2001) }),
    errorCode('invalid_input'),
  );
  assert.equal(
    app.chat.appendUser({ ...scope, operationId: 'limit', content: '😀'.repeat(2000) }).content
      .length,
    4000,
  );
  assert.throws(
    () =>
      app.chat.appendAssistant({
        ...scope,
        operationId: 'bad-ref',
        content: 'bad',
        references: [{ ...evidence, originalUrl: 'javascript:alert(1)' }],
      }),
    errorCode('invalid_input'),
  );
});

test('acceptance shares one transaction: request/task failures roll back messages and replay precedes busy', (t) => {
  const { app, scope, database } = fixture(t);
  new DemoRequestParticipant(database);
  const input = { ...scope, requestId: 'request', taskId: 'task', text: 'accepted unchanged' };
  const before = app.chat.getMessages(scope);
  assert.throws(() => acceptDemoMessage(app, input, true));
  assert.deepEqual(app.chat.getMessages(scope), before);
  assert.equal(
    database.connection.prepare('SELECT count(*) AS n FROM demo_requests').get()!['n'],
    0,
  );
  assert.equal(database.connection.prepare('SELECT count(*) AS n FROM demo_tasks').get()!['n'], 0);
  const accepted = acceptDemoMessage(app, input);
  assert.deepEqual(acceptDemoMessage(app, input), accepted);
  assert.throws(() => acceptDemoMessage(app, { ...input, text: 'changed' }), errorCode('conflict'));
  assert.throws(
    () => acceptDemoMessage(app, { ...input, requestId: 'new', taskId: 'new' }),
    errorCode('conflict'),
  );
  assert.equal(app.chat.getMessages(scope).messages.length, 1);
  assert.equal(
    app.chat.getArtifacts({ ...scope, key: { kind: 'request', id: 'request' } }).messages[0]!.id,
    accepted.messageId,
  );
});

test('unit of work rejects async callbacks and expired transaction capabilities', (t) => {
  const { app, scope } = fixture(t);
  let retained: LearningWork | undefined;
  const escaped = app.chatTransactions.run(
    () => ({}),
    (work) => {
      retained = work;
      return work.chat.getChat;
    },
  );
  assert.throws(() => escaped('user'), /expired/);
  assert.throws(() => retained!.chat.getChat('user'), /expired/);
  const before = app.chat.getMessages(scope);
  assert.throws(() =>
    app.chatTransactions.run(
      () => ({}),
      (work) => {
        app.chatTransactions.appendUser(work, {
          ...scope,
          operationId: 'async',
          content: 'rollback',
        });
        return Promise.resolve('invalid') as never;
      },
    ),
  );
  assert.deepEqual(app.chat.getMessages(scope), before);
});

test('followup keeps the question pending; evaluation failures retain accepted input and success produces one official feedback', (t) => {
  const { app, scope, start, database } = fixture(t);
  const session = start();
  const questionInput = {
    ...scope,
    sessionId: session.id,
    operationId: 'question',
    sequence: 0,
    kind: 'question' as const,
    assessmentLevel: 1 as const,
    content: 'Question?',
    references: [evidence],
    taskId: 'teaching',
  };
  const question = app.chatLearning.appendStep(questionInput);
  const user = app.chat.appendUser({
    ...scope,
    operationId: 'answer',
    content: ' raw answer\n',
    taskId: 'evaluation',
    requestId: 'answer-request',
  });
  app.chat.appendAssistant({
    ...scope,
    operationId: 'followup',
    content: 'Clarification',
    references: [],
    context: { sessionId: session.id, stepId: question.step.id },
  });
  assert.equal(app.context.getSubmission(scope.userId, session.id, question.step.id), null);
  const input = {
    ...scope,
    sessionId: session.id,
    stepId: question.step.id,
    operationId: 'evaluate',
    acceptedUserMessageId: user.id,
    evaluation: correct,
    taskId: 'evaluation',
    requestId: 'answer-request',
  };
  assert.throws(
    () => app.chatLearning.submitEvaluation({ ...input, evaluation: { ...correct, feedback: '' } }),
    errorCode('invalid_input'),
  );
  assert.ok(app.chat.getMessages(scope).messages.some((message) => message.id === user.id));
  database.connection.exec(
    "CREATE TEMP TRIGGER fail_feedback BEFORE INSERT ON chat_messages WHEN json_extract(NEW.data,'$.content')='已保存的评价' BEGIN SELECT RAISE(ABORT,'injected feedback failure'); END",
  );
  const before = app.chat.getMessages(scope);
  assert.throws(() => app.chatLearning.submitEvaluation(input));
  assert.deepEqual(app.chat.getMessages(scope), before);
  assert.equal(app.context.getSubmission(scope.userId, session.id, question.step.id), null);
  database.connection.exec('DROP TRIGGER fail_feedback');
  const result = app.chatLearning.submitEvaluation(input);
  assert.deepEqual(app.chatLearning.submitEvaluation(input), result);
  const artifacts = app.chat.getArtifacts({ ...scope, key: { kind: 'task', id: 'evaluation' } });
  assert.equal(
    artifacts.messages.filter((message) => message.content === correct.feedback).length,
    1,
  );
  assert.ok(artifacts.links.some((link) => link.kind === 'answer' && link.messageId === user.id));
  assert.ok(
    artifacts.links.some((link) => link.kind === 'evaluation' && link.stepId === question.step.id),
  );
  assert.equal(
    Number(database.connection.prepare('SELECT count(*) AS n FROM learning_steps').get()!['n']),
    1,
  );
  assert.deepEqual(app.chatLearning.appendStep(questionInput), question);
  assert.throws(
    () =>
      app.steps.append({
        ...questionInput,
        operationId: 'duplicate-feedback',
        sequence: 1,
        kind: 'feedback',
        content: correct.feedback,
      }),
    errorCode('conflict'),
  );

  const repeated = app.chatLearning.submitEvaluation({
    ...input,
    operationId: 'retry-eval',
    taskId: 'retry',
    requestId: 'retry-request',
    evaluation: { result: 'incorrect', feedback: 'Do not overwrite' },
  });
  assert.ok(repeated.messages.some((message) => message.content === correct.feedback));
  const retry = app.chat.getArtifacts({ ...scope, key: { kind: 'task', id: 'retry' } });
  assert.equal(
    retry.messages.find((message) => message.content === correct.feedback)!.origin.taskId,
    'evaluation',
  );
  assert.equal(
    retry.artifacts.every((artifact) => artifact.usage === 'referenced'),
    true,
  );
  const changed = app.chat.appendUser({
    ...scope,
    operationId: 'changed',
    content: 'raw answer\n',
  });
  assert.throws(
    () =>
      app.chatLearning.submitEvaluation({
        ...input,
        operationId: 'changed-eval',
        acceptedUserMessageId: changed.id,
      }),
    errorCode('conflict'),
  );
  assert.ok(app.chat.getMessages(scope).messages.some((message) => message.id === changed.id));
});

test('step and message projection rollback together, legacy signatures share projection, and display links preserve origin', (t) => {
  const { app, scope, start, database } = fixture(t);
  const session = start();
  const input = {
    userId: scope.userId,
    sessionId: session.id,
    operationId: 'step',
    sequence: 0,
    kind: 'question' as const,
    assessmentLevel: 1 as const,
    content: 'Persist?',
    references: [],
  };
  const version = app.context.getSession(scope.userId, session.id).stateVersion;
  database.connection.exec(
    "CREATE TEMP TRIGGER fail_message BEFORE INSERT ON chat_messages BEGIN SELECT RAISE(ABORT,'injected'); END",
  );
  assert.throws(() => app.steps.append(input));
  assert.equal(app.context.getSession(scope.userId, session.id).stateVersion, version);
  assert.equal(
    Number(database.connection.prepare('SELECT count(*) AS n FROM learning_steps').get()!['n']),
    0,
  );
  database.connection.exec('DROP TRIGGER fail_message');
  const step = app.steps.append(input);
  assert.deepEqual(app.steps.append(input), step);
  const answerInput = {
    userId: scope.userId,
    sessionId: session.id,
    stepId: step.id,
    operationId: 'answer',
    answer: 'x',
    evaluation: correct,
  };
  app.steps.submit(answerInput);
  app.steps.submit(answerInput);
  const page = app.chat.getMessages(scope);
  assert.equal(page.messages.length, 4);
  const feedback = page.messages.at(-1)!;
  const linked = app.chat.linkArtifacts({
    ...scope,
    operationId: 'display',
    key: { kind: 'task', id: 'display-task' },
    messageIds: [feedback.id],
  });
  assert.deepEqual(linked[0], feedback);
  assert.equal(app.chat.getMessages(scope).messages.length, 4);
  assert.equal(
    app.chat
      .getArtifacts({
        ...scope,
        key: {
          kind: 'operation',
          resourceId: step.id,
          action: 'submit_answer',
          operationId: 'answer',
        },
      })
      .links.some((link) => link.kind === 'evaluation'),
    true,
  );
  const other = app.chat.getOrCreate('other');
  assert.throws(
    () =>
      app.chat.linkArtifacts({
        userId: 'other',
        chatId: other.id,
        operationId: 'foreign',
        key: { kind: 'task', id: 'display-task' },
        messageIds: [feedback.id],
      }),
    errorCode('not_found'),
  );
});

test('one accepted message cannot answer a different question and learning context is part of message idempotency', (t) => {
  const { app, scope, start } = fixture(t);
  const session = start();
  const question = app.steps.append({
    userId: scope.userId,
    sessionId: session.id,
    operationId: 'q',
    sequence: 0,
    kind: 'question',
    assessmentLevel: 1,
    content: 'Q',
    references: [],
  });
  const user = app.chat.appendUser({ ...scope, operationId: 'u', content: 'x' });
  const input = {
    ...scope,
    sessionId: session.id,
    stepId: question.id,
    operationId: 'eval',
    acceptedUserMessageId: user.id,
    evaluation: correct,
  };
  app.chatLearning.submitEvaluation(input);
  const countBeforeRetry = app.chat.getMessages(scope).messages.length;
  const replay = app.chatLearning.submitEvaluation({
    ...input,
    requestId: 'retry-request',
    taskId: 'retry-task',
  });
  assert.equal(app.chat.getMessages(scope).messages.length, countBeforeRetry);
  assert.ok(replay.messages.some((message) => message.content === correct.feedback));
  assert.ok(
    app.chat
      .getArtifacts({ ...scope, key: { kind: 'task', id: 'retry-task' } })
      .links.some((link) => link.kind === 'evaluation'),
  );
  assert.throws(
    () =>
      app.chatLearning.submitEvaluation({
        ...input,
        requestId: 'bad-retry',
        taskId: 'bad-retry',
        evaluation: { result: 'incorrect', feedback: 'different model output' },
      }),
    errorCode('conflict'),
  );
  assert.throws(
    () => app.chatLearning.submitEvaluation({ ...input, draftId: 'different' }),
    errorCode('conflict'),
  );
  const next = app.steps.append({
    userId: scope.userId,
    sessionId: session.id,
    operationId: 'next',
    sequence: 1,
    kind: 'question',
    assessmentLevel: 1,
    content: 'Next',
    references: [],
  });
  assert.throws(
    () =>
      app.chatLearning.submitEvaluation({ ...input, operationId: 'other-eval', stepId: next.id }),
    errorCode('conflict'),
  );
  assert.throws(
    () =>
      app.chatLearning.submitEvaluation({
        ...input,
        operationId: 'assistant-eval',
        acceptedUserMessageId: app.chat
          .getMessages(scope)
          .messages.find((message) => message.role === 'assistant')!.id,
      }),
    errorCode('invalid_input'),
  );
});

test('legacy migration is repeatable and preserves original facts, long answers, operations and evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-chat-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'legacy.sqlite');
  const database = new SqliteDatabase(path);
  migrate(
    database,
    migrations.filter((migration) => migration.version <= 3),
  );
  const legacy = createLearningServices(
    new SqliteLearningStore(database),
    new SqliteTopicStore(database),
  );
  legacy.topics.create({ id: 'topic', name: 'Topic', aliases: [], parentId: null });
  const session = legacy.sessions.start({
    userId: 'user',
    topicId: 'topic',
    operationId: 'start',
    originalRequest: 'Old request',
    availableMinutes: 20,
    goal: 'Old goal',
  });
  const question = {
    userId: 'user',
    sessionId: session.id,
    operationId: 'question',
    sequence: 0,
    kind: 'question' as const,
    assessmentLevel: 1 as const,
    content: 'Old question',
    references: [evidence],
  };
  const step = legacy.steps.append(question);
  const answer = {
    userId: 'user',
    sessionId: session.id,
    stepId: step.id,
    operationId: 'answer',
    answer: 'x'.repeat(2100),
    evaluation: correct,
  };
  legacy.steps.submit(answer);
  const facts = database.connection.prepare('SELECT data FROM learning_steps ORDER BY id').all();
  const operations = database.connection
    .prepare('SELECT * FROM learning_operations ORDER BY operation_id')
    .all();
  database.close();
  const config = loadConfig({ STUDY_DATABASE_PATH: path });
  let app = openBusiness({ config });
  try {
    const scope = { userId: 'user', chatId: app.chat.getOrCreate('user').id };
    const page = app.chat.getMessages(scope);
    assert.equal(page.messages.length, 4);
    assert.deepEqual(
      page.messages.map((message) => message.content),
      ['Old request', 'Old question', answer.answer, correct.feedback],
    );
    assert.ok(
      page.messages.every(
        (message) => message.origin.kind === 'legacy' && message.origin.requestId === null,
      ),
    );
    assert.deepEqual(page.messages[1]!.references, [evidence]);
    assert.ok(
      app.chat
        .getArtifacts({
          ...scope,
          key: {
            kind: 'operation',
            resourceId: step.id,
            action: 'submit_answer',
            operationId: 'answer',
          },
        })
        .links.some((link) => link.kind === 'evaluation'),
    );
    app.steps.append(question);
    app.steps.submit(answer);
    assert.equal(app.chat.getMessages(scope).messages.length, 4);
    const afterReplay = app.chat.getMessages(scope);
    app.close();
    app = openBusiness({ config });
    assert.deepEqual(app.chat.getMessages(scope), afterReplay);
    const inspect = new SqliteDatabase(path);
    try {
      assert.deepEqual(
        inspect.connection.prepare('SELECT data FROM learning_steps ORDER BY id').all(),
        facts,
      );
      assert.deepEqual(
        inspect.connection.prepare('SELECT * FROM learning_operations ORDER BY operation_id').all(),
        operations,
      );
      // Force a repeat of the data pass, not only the startup marker fast path.
      inspect.connection
        .prepare('DELETE FROM chat_backfills WHERE name=?')
        .run('learning-to-chat-v1');
    } finally {
      inspect.close();
    }
    app.close();
    app = openBusiness({ config });
    assert.deepEqual(app.chat.getMessages(scope), afterReplay);
  } finally {
    app.close();
  }
});

test('file-backed chat demo restores committed messages and task artifacts after restart', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-chat-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const result = runChatPersistenceDemo(join(directory, 'demo.sqlite'));
  assert.equal(result.messages, 6);
  assert.equal(result.checks.length, 6);
});

test('chat references use the real validator and keep the published snapshot after a newer version', (t) => {
  const { database, scope } = fixture(t);
  const store = new SqliteKnowledgeStore(database);
  const publish = new PublishService(store, ['source']);
  const query = new QueryService(store, { now: () => utcTimestamp('2026-09-06T12:00:00.000Z') });
  const document = normalizeDocument({
    sourceId: 'source',
    stableId: 'article',
    url: 'https://example.org/article',
    title: 'Agent history',
    sourceType: 'official_documentation',
    publisher: 'Demo',
    body: 'Agent persistent evidence history. '.repeat(10),
    fetchedAt: '2026-09-06T10:00:00.000Z',
    publishedAt: '2026-09-06T09:00:00.000Z',
  });
  assert.equal(publish.publish({ document, chunks: chunkDocument(document) }).status, 'published');
  const found = query.query({
    requestId: 'retrieve',
    query: 'Agent',
    intent: 'learning',
    count: 1,
  });
  assert.equal(found.status, 'found');
  if (found.status !== 'found') {
    throw new Error('Expected evidence');
  }
  const reference = found.evidence[0]!;
  const app = createChat(database, { references: new ReferenceService(store) });
  const input = {
    ...scope,
    operationId: 'evidence',
    content: 'A sourced explanation',
    references: [reference],
  };
  const saved = app.chat.appendAssistant(input);
  assert.throws(
    () =>
      app.chat.appendAssistant({
        ...input,
        operationId: 'forged',
        references: [{ ...reference, text: 'forged' }],
      }),
    errorCode('invalid_input'),
  );
  const newer = normalizeDocument({
    sourceId: 'source',
    stableId: 'article',
    url: 'https://example.org/article',
    title: 'Agent history',
    sourceType: 'official_documentation',
    publisher: 'Demo',
    body: 'Agent changed persistent evidence. '.repeat(10),
    fetchedAt: '2026-09-06T11:00:00.000Z',
    publishedAt: '2026-09-06T09:00:00.000Z',
  });
  assert.equal(
    publish.publish({ document: newer, chunks: chunkDocument(newer) }).status,
    'published',
  );
  assert.deepEqual(app.chat.getMessages(scope).messages[0]!.references, [reference]);
  assert.deepEqual(app.chat.appendAssistant(input), saved);
  assert.notEqual(newer.id, reference.documentVersionId);
});

test('cross-topic histories stay in one chat and failed backfill rolls back before reopening', (t) => {
  const { app, scope, start, database } = fixture(t);
  const session = start();
  app.steps.append({
    userId: scope.userId,
    sessionId: session.id,
    operationId: 'first',
    sequence: 0,
    kind: 'explanation',
    content: 'First topic',
    references: [],
  });
  app.topics.create({ id: 'second', name: 'Second', aliases: [], parentId: null });
  const second = app.sessions.start({
    userId: scope.userId,
    topicId: 'second',
    originalRequest: 'Second request',
    availableMinutes: 20,
    goal: 'Second',
    operationId: 'start-second',
  });
  app.steps.append({
    userId: scope.userId,
    sessionId: second.id,
    operationId: 'second',
    sequence: 0,
    kind: 'explanation',
    content: 'Second topic',
    references: [],
  });
  assert.equal(app.chat.getOrCreate(scope.userId).id, scope.chatId);
  assert.deepEqual(
    app.chat.getMessages(scope).messages.map((message) => message.sequence),
    [1, 2, 3, 4],
  );
  assert.equal(new Set(app.chat.getMessages(scope).links.map((link) => link.sessionId)).size, 2);
  database.connection.prepare('DELETE FROM chat_backfills').run();
  database.connection.exec(
    "CREATE TEMP TRIGGER fail_backfill BEFORE INSERT ON chat_backfills BEGIN SELECT RAISE(ABORT,'backfill failure'); END",
  );
  const before = app.chat.getMessages(scope);
  assert.throws(() => createChat(database));
  assert.deepEqual(app.chat.getMessages(scope), before);
  database.connection.exec('DROP TRIGGER fail_backfill');
  createChat(database);
  assert.equal(app.chat.getMessages(scope).messages.length, before.messages.length);
});
