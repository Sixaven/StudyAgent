import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createLearningServices } from '../../src/bootstrap/business.js';
import { createChat } from '../../src/bootstrap/chat/index.js';
import type {
  ArtifactKey,
  ChatMessage,
  ChatScope,
  MessageLink,
} from '../../src/business/learning/domain/chat.js';
import { BusinessError } from '../../src/business/shared/contracts.js';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { SqliteLearningStore } from '../../src/infrastructure/sqlite/learning/learning-store.js';
import { SqliteTopicStore } from '../../src/infrastructure/sqlite/learning/topic-store.js';

const identicalContent = '同一段完整正文，分别属于旧步骤、独立回复、新步骤和正式评价。';
const writeKinds = ['assistant', 'step', 'evaluation'] as const;
type WriteKind = (typeof writeKinds)[number];
type OperationKey = Extract<ArtifactKey, { kind: 'operation' }>;

function compose(database: SqliteDatabase) {
  return {
    ...createLearningServices(new SqliteLearningStore(database), new SqliteTopicStore(database)),
    ...createChat(database),
  };
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-stream-business-'));
  const path = join(directory, 'business.sqlite');
  let database = new SqliteDatabase(path);
  migrate(database);
  let app = compose(database);
  app.topics.create({ id: 'topic', name: 'Topic', parentId: null, aliases: [] });
  const scope: ChatScope = { userId: 'user', chatId: app.chat.getOrCreate('user').id };

  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  return {
    scope,
    get database() {
      return database;
    },
    get app() {
      return app;
    },
    reopen() {
      database.close();
      database = new SqliteDatabase(path);
      migrate(database);
      app = compose(database);
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

function formalMessage(
  setup: Fixture,
  key: OperationKey,
  relation: { sessionId: string; stepId: string; kind: MessageLink['kind'] },
): ChatMessage {
  const artifacts = setup.app.chat.getArtifacts({ ...setup.scope, key });
  const matchingLinks = artifacts.links.filter(
    (link) =>
      link.sessionId === relation.sessionId &&
      link.stepId === relation.stepId &&
      link.kind === relation.kind,
  );
  assert.equal(matchingLinks.length, 1, 'The operation and exact relation identify one message');

  const [link] = matchingLinks;
  assert.ok(link);
  const byId = new Map(artifacts.messages.map((message) => [message.id, message]));
  const message = byId.get(link.messageId);
  assert.ok(message, 'The related message is present in this operation result');
  assert.ok(
    artifacts.artifacts.some(
      (artifact) => artifact.messageId === message.id && artifact.key.kind === 'operation',
    ),
  );
  return message;
}

function prepareWrite(setup: Fixture, kind: WriteKind) {
  const { scope } = setup;
  const session = setup.app.sessions.start({
    userId: scope.userId,
    topicId: 'topic',
    originalRequest: `Learn ${kind}`,
    availableMinutes: 20,
    goal: 'Learning persistence',
    operationId: `start-${kind}`,
  });
  const old = setup.app.chatLearning.appendStep({
    ...scope,
    sessionId: session.id,
    operationId: `old-${kind}`,
    sequence: 0,
    kind: 'explanation',
    content: identicalContent,
    references: [],
    requestId: `old-request-${kind}`,
    taskId: `old-task-${kind}`,
  });
  let targetStepId = old.step.id;

  if (kind === 'evaluation') {
    const question = setup.app.chatLearning.appendStep({
      ...scope,
      sessionId: session.id,
      operationId: 'question',
      sequence: 1,
      kind: 'question',
      assessmentLevel: 1,
      content: identicalContent,
      references: [],
    });
    targetStepId = question.step.id;
  }

  const accepted = setup.app.chat.appendUser({
    ...scope,
    operationId: `accepted-${kind}`,
    content: '  用户已接受的原始输入\r\n',
    requestId: `accepted-request-${kind}`,
    taskId: `accepted-task-${kind}`,
  });
  const correlation = {
    ...scope,
    operationId: 'formal',
    requestId: `formal-request-${kind}`,
    taskId: `formal-task-${kind}`,
  };
  const key: OperationKey = {
    kind: 'operation',
    resourceId: scope.chatId,
    action: 'append_assistant',
    operationId: correlation.operationId,
  };

  if (kind === 'step') {
    key.resourceId = session.id;
    key.action = 'append_step';
  } else if (kind === 'evaluation') {
    key.resourceId = targetStepId;
    key.action = 'submit_answer';
  }

  const assistantInput = {
    ...correlation,
    content: identicalContent,
    references: [],
    context: { sessionId: session.id, stepId: targetStepId },
  };
  const stepInput = {
    ...correlation,
    sessionId: session.id,
    acceptedUserMessageId: accepted.id,
    sequence: 1,
    kind: 'question' as const,
    assessmentLevel: 1 as const,
    content: identicalContent,
    references: [],
  };
  const evaluationInput = {
    ...correlation,
    sessionId: session.id,
    stepId: targetStepId,
    acceptedUserMessageId: accepted.id,
    evaluation: { result: 'correct' as const, feedback: identicalContent },
  };

  return {
    kind,
    key,
    sessionId: session.id,
    accepted,
    save(): { result: unknown; message: ChatMessage } {
      if (kind === 'assistant') {
        const result = setup.app.chat.appendAssistant(assistantInput);
        const message = formalMessage(setup, key, {
          sessionId: session.id,
          stepId: targetStepId,
          kind: 'context',
        });
        assert.deepEqual(message, result);
        return { result, message };
      }

      if (kind === 'step') {
        const result = setup.app.chatLearning.appendStep(stepInput);
        const message = formalMessage(setup, key, {
          sessionId: session.id,
          stepId: result.step.id,
          kind: 'step',
        });
        return { result, message };
      }

      const result = setup.app.chatLearning.submitEvaluation(evaluationInput);
      const message = formalMessage(setup, key, {
        sessionId: session.id,
        stepId: targetStepId,
        kind: 'evaluation',
      });
      assert.ok(result.step.kind === 'question' || result.step.kind === 'practice');
      assert.ok(result.step.status === 'completed');
      assert.equal(message.content, result.step.submission.evaluation.feedback);
      return { result, message };
    },
  };
}

type PreparedWrite = ReturnType<typeof prepareWrite>;

// Complete rows also preserve immutable JSON, source bindings, fingerprints and origins.
const snapshotQueries = {
  sessions: 'SELECT * FROM learning_sessions ORDER BY id',
  steps: 'SELECT * FROM learning_steps ORDER BY id',
  stateVersions: 'SELECT * FROM learning_state_versions ORDER BY user_id,topic_id',
  mastery: 'SELECT * FROM topic_mastery ORDER BY user_id,topic_id',
  reviews: 'SELECT * FROM review_tasks ORDER BY id',
  masteryChanges: 'SELECT * FROM mastery_changes ORDER BY id',
  reviewHistory: 'SELECT * FROM review_history ORDER BY id',
  completions: 'SELECT * FROM completion_results ORDER BY session_id',
  learningOperations:
    'SELECT * FROM learning_operations ORDER BY user_id,resource_id,action,operation_id',
  chats: 'SELECT * FROM chats ORDER BY id',
  messages: 'SELECT * FROM chat_messages ORDER BY id',
  messageLinks: 'SELECT * FROM chat_message_links ORDER BY message_id,session_id,step_id,kind',
  artifactLinks: 'SELECT * FROM chat_artifact_links ORDER BY artifact_key,message_id',
  chatOperations: 'SELECT * FROM chat_operations ORDER BY user_id,chat_id,operation_key',
};

function snapshot(database: SqliteDatabase) {
  return Object.fromEntries(
    Object.entries(snapshotQueries).map(([name, query]) => [
      name,
      database.connection.prepare(query).all(),
    ]),
  );
}

interface FailureCheckpoint {
  messageCount: number;
  stepCount: number;
  messageLinkCount: number;
  artifactCount: number;
  learningOperationCount: number;
  chatOperationCount: number;
  newOperationLinks: number;
  nextSequence: number;
  chatVersion: number;
  sessionStatus: string;
  stateVersion: number;
  acceptedSourceKey: string | null;
}

function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function failLastArtifact(setup: Fixture, write: PreparedWrite) {
  const checkpoints: FailureCheckpoint[] = [];
  const { connection } = setup.database;
  connection.function('f07_before_final_artifact', (value) => {
    checkpoints.push(JSON.parse(String(value)) as FailureCheckpoint);
    return 0;
  });

  const operationPredicate = `json_extract(NEW.artifact_key,'$.kind')='operation'
    AND json_extract(NEW.artifact_key,'$.resourceId')=${sqlText(write.key.resourceId)}
    AND json_extract(NEW.artifact_key,'$.action')=${sqlText(write.key.action)}
    AND json_extract(NEW.artifact_key,'$.operationId')=${sqlText(write.key.operationId)}`;
  let lastMessagePredicate = '1=1';

  if (write.kind === 'step') {
    // appendStep projects its new step first, then associates the accepted input last.
    lastMessagePredicate = `NEW.message_id=${sqlText(write.accepted.id)}`;
  } else if (write.kind === 'evaluation') {
    // Question and answer associations precede the final official feedback association.
    lastMessagePredicate = `EXISTS (
      SELECT 1 FROM chat_message_links
      WHERE message_id=NEW.message_id AND kind='evaluation'
        AND session_id=${sqlText(write.sessionId)} AND step_id=${sqlText(write.key.resourceId)}
    )`;
  }

  connection.exec(`
    CREATE TEMP TRIGGER f07_fail_final_artifact
    BEFORE INSERT ON chat_artifact_links
    WHEN ${operationPredicate} AND ${lastMessagePredicate}
    BEGIN
      SELECT f07_before_final_artifact(json_object(
        'messageCount',(SELECT count(*) FROM chat_messages),
        'stepCount',(SELECT count(*) FROM learning_steps),
        'messageLinkCount',(SELECT count(*) FROM chat_message_links),
        'artifactCount',(SELECT count(*) FROM chat_artifact_links),
        'learningOperationCount',(SELECT count(*) FROM learning_operations),
        'chatOperationCount',(SELECT count(*) FROM chat_operations),
        'newOperationLinks',(SELECT count(*) FROM chat_artifact_links
          WHERE artifact_key=NEW.artifact_key),
        'nextSequence',(SELECT next_sequence FROM chats WHERE id=NEW.chat_id),
        'chatVersion',(SELECT version FROM chats WHERE id=NEW.chat_id),
        'sessionStatus',(SELECT status FROM learning_sessions
          WHERE id=${sqlText(write.sessionId)}),
        'stateVersion',(SELECT version FROM learning_state_versions
          WHERE user_id=${sqlText(setup.scope.userId)} AND topic_id='topic'),
        'acceptedSourceKey',(SELECT source_key FROM chat_messages
          WHERE id=${sqlText(write.accepted.id)})
      ));
      SELECT RAISE(ABORT,'f07 final artifact failure');
    END;
  `);

  return checkpoints;
}

test('F07 locates identical formal content by full operation and exact relation after replay and reopen', (t) => {
  const setup = fixture(t);
  const writes = writeKinds.map((kind) => prepareWrite(setup, kind));
  const saved = writes.map((write) => write.save());
  assert.equal(new Set(saved.map((value) => value.message.id)).size, writeKinds.length);

  for (const value of saved) {
    assert.equal(value.message.content, identicalContent);
    assert.equal(value.message.origin.kind, 'interaction');
  }

  const committed = snapshot(setup.database);
  for (const [index, write] of writes.entries()) {
    assert.deepEqual(write.save(), saved[index]);
    assert.deepEqual(
      setup.app.chat.getArtifacts({
        ...setup.scope,
        key: { ...write.key, resourceId: 'unrelated-resource' },
      }).messages,
      [],
    );
  }
  assert.deepEqual(snapshot(setup.database), committed);

  setup.reopen();
  assert.deepEqual(snapshot(setup.database), committed);
  for (const [index, write] of writes.entries()) {
    assert.deepEqual(write.save(), saved[index]);
  }
  assert.deepEqual(snapshot(setup.database), committed);
});

for (const kind of writeKinds) {
  test(`F07 ${kind} rolls back all facts at the last artifact write and keeps accepted input`, (t) => {
    const setup = fixture(t);
    const write = prepareWrite(setup, kind);
    const before = snapshot(setup.database);
    const beforePage = setup.app.chat.getMessages(setup.scope);
    const beforeChat = setup.app.chat.getOrCreate(setup.scope.userId);
    const beforeSession = setup.app.context.getSession(setup.scope.userId, write.sessionId);
    const checkpoints = failLastArtifact(setup, write);

    assert.throws(
      () => write.save(),
      (error: unknown) => error instanceof BusinessError && error.code === 'conflict',
    );
    assert.equal(checkpoints.length, 1, 'The intended last association was reached');
    const [checkpoint] = checkpoints;
    assert.ok(checkpoint);
    assert.equal(checkpoint.messageCount, before['messages']!.length + 1);
    assert.equal(checkpoint.stepCount, before['steps']!.length + (kind === 'step' ? 1 : 0));
    assert.ok(checkpoint.messageLinkCount > before['messageLinks']!.length);
    assert.ok(checkpoint.artifactCount > before['artifactLinks']!.length);
    assert.equal(
      checkpoint.learningOperationCount,
      before['learningOperations']!.length + (kind === 'assistant' ? 0 : 1),
    );
    // The chat operation result is cached only after every association succeeds.
    assert.equal(checkpoint.chatOperationCount, before['chatOperations']!.length);
    const precedingOperationLinks = { assistant: 0, step: 1, evaluation: 2 };
    assert.equal(checkpoint.newOperationLinks, precedingOperationLinks[kind]);
    assert.equal(checkpoint.nextSequence, beforeChat.nextSequence + 1);
    assert.ok(checkpoint.chatVersion > beforeChat.version);
    assert.equal(checkpoint.sessionStatus, kind === 'step' ? 'awaiting_answer' : 'in_progress');
    assert.equal(
      checkpoint.stateVersion,
      beforeSession.stateVersion + (kind === 'assistant' ? 0 : 1),
    );
    if (kind === 'evaluation') {
      assert.ok(checkpoint.acceptedSourceKey, 'The accepted answer was bound before the failure');
    }

    assert.deepEqual(snapshot(setup.database), before);
    assert.deepEqual(setup.app.chat.getMessages(setup.scope), beforePage);
    assert.deepEqual(
      setup.app.context.getSession(setup.scope.userId, write.sessionId),
      beforeSession,
    );
    const acceptedById = new Map(beforePage.messages.map((message) => [message.id, message]));
    assert.deepEqual(acceptedById.get(write.accepted.id), write.accepted);

    setup.database.connection.exec('DROP TRIGGER f07_fail_final_artifact');
    setup.reopen();
    assert.deepEqual(snapshot(setup.database), before);
    const saved = write.save();
    assert.equal(saved.message.content, identicalContent);
    assert.equal(saved.message.sequence, beforeChat.nextSequence);
    const committed = snapshot(setup.database);
    assert.deepEqual(write.save(), saved);
    assert.deepEqual(snapshot(setup.database), committed);
  });

  test(`F07 ${kind} keeps committed identity when the caller observer throws`, (t) => {
    const setup = fixture(t);
    const write = prepareWrite(setup, kind);
    const saved = write.save();
    const committed = snapshot(setup.database);
    const observer = (_message: ChatMessage): never => {
      throw new Error('caller observer failed after business returned');
    };

    // This callback runs after the complete business call has returned and committed.
    assert.throws(() => observer(saved.message), /caller observer failed after business returned/);
    assert.deepEqual(snapshot(setup.database), committed);
    const reread = setup.app.chat.getArtifacts({ ...setup.scope, key: write.key });
    const byId = new Map(reread.messages.map((message) => [message.id, message]));
    assert.deepEqual(byId.get(saved.message.id), saved.message);
    assert.deepEqual(write.save(), saved);

    setup.reopen();
    assert.deepEqual(snapshot(setup.database), committed);
    assert.deepEqual(write.save(), saved);
    assert.deepEqual(snapshot(setup.database), committed);
  });
}
