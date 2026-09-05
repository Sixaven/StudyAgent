import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBusiness } from '../../../src/bootstrap/business.js';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { acceptDemoMessage } from '../../support/chat/acceptance-fixture.js';

export function runChatPersistenceDemo(databasePath: string) {
  const config = loadConfig({ STUDY_DATABASE_PATH: databasePath });
  let app = openBusiness({ config });
  try {
    const userId = 'chat-demo';
    const chat = app.chat.getOrCreate(userId);
    const scope = { userId, chatId: chat.id };
    const request = { ...scope, requestId: 'request-1', taskId: 'task-1', text: '  学习 Agent\n' };
    assert.throws(() => acceptDemoMessage(app, request, true));
    assert.equal(app.chat.getMessages(scope).messages.length, 0);
    const accepted = acceptDemoMessage(app, request);
    assert.deepEqual(acceptDemoMessage(app, request), accepted);
    app.topics.create({ id: 'chat-demo-topic', name: 'Chat demo', aliases: [], parentId: null });
    const session = app.sessions.start({
      userId,
      topicId: 'chat-demo-topic',
      originalRequest: request.text,
      availableMinutes: 20,
      goal: 'Understand persistence',
      operationId: 'start',
    });
    const question = app.chatLearning.appendStep({
      ...scope,
      sessionId: session.id,
      operationId: 'question',
      sequence: 0,
      kind: 'question',
      assessmentLevel: 1,
      content: '工具调用结果为什么需要保存？',
      references: [],
      acceptedUserMessageId: accepted.messageId,
      requestId: 'request-1',
      taskId: 'task-1',
    });
    const followup = app.chat.appendUser({
      ...scope,
      operationId: 'followup',
      content: '能再解释一下吗？',
    });
    app.chat.appendAssistant({
      ...scope,
      operationId: 'clarify',
      content: '保存后才能在下一次运行时读取事实。',
      references: [],
      context: { sessionId: session.id, stepId: question.step.id },
    });
    assert.equal(app.context.getSubmission(userId, session.id, question.step.id), null);
    const answer = app.chat.appendUser({
      ...scope,
      operationId: 'answer',
      content: '为了恢复已保存事实',
      requestId: 'request-2',
      taskId: 'task-2',
    });
    const submission = {
      ...scope,
      sessionId: session.id,
      stepId: question.step.id,
      operationId: 'evaluate',
      acceptedUserMessageId: answer.id,
      evaluation: { result: 'correct' as const, feedback: '正确，持久事实可在重启后恢复。' },
      requestId: 'request-2',
      taskId: 'task-2',
    };
    const result = app.chatLearning.submitEvaluation(submission);
    assert.deepEqual(app.chatLearning.submitEvaluation(submission), result);
    const before = app.chat.getMessages(scope);
    // Simulated model failure occurs AFTER business commit; no compensating delete.
    assert.throws(() => {
      throw new Error('Simulated next model round failure');
    });
    app.close();
    app = openBusiness({ config });
    assert.deepEqual(app.chat.getMessages(scope), before);
    const artifacts = app.chat.getArtifacts({ ...scope, key: { kind: 'task', id: 'task-2' } });
    assert.ok(
      artifacts.messages.some((message) => message.content === submission.evaluation.feedback),
    );
    assert.ok(before.messages.some((message) => message.id === followup.id));
    return {
      databasePath,
      messages: before.messages.length,
      chatVersion: before.chatVersion,
      checks: [
        'acceptance rollback',
        'request replay',
        'followup without submission',
        'atomic feedback',
        'saved artifacts after failure',
        'restart history',
      ],
    };
  } finally {
    app.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-chat-demo-'));
  console.log(JSON.stringify(runChatPersistenceDemo(join(directory, 'chat.sqlite')), null, 2));
}
