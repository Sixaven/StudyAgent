import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatRunner } from '../../../src/agent/chat/runner.js';
import type { Model, ModelAction } from '../../../src/agent/contracts.js';
import { ChatExecutionError, type ExternalTask } from '../../../src/application/chat/contracts.js';
import { localBusiness, recordingHooks, streamedEngine } from './support/fixtures.js';

type LocalBusiness = ReturnType<typeof localBusiness>;

function followUpRoute(query = 'Agent'): ModelAction {
  return {
    kind: 'final',
    text: JSON.stringify({
      action: 'follow_up',
      topic: null,
      availableMinutes: null,
      goal: null,
      followUpQuery: query,
    }),
  };
}

function assistants(fixture: LocalBusiness, task: ExternalTask) {
  return fixture.business.messages
    .getArtifacts({
      userId: task.userId,
      chatId: task.chatId,
      key: { kind: 'task', id: task.taskId },
    })
    .messages.filter((message) => message.role === 'assistant');
}

function awaitingQuestion(fixture: LocalBusiness) {
  const result = fixture.business.learning.knowledge.query({
    requestId: 'question-evidence',
    query: 'Agent',
    count: 3,
    intent: 'learning',
  });
  assert.equal(result.status, 'found');
  assert.ok(result.evidence.length);
  const topic = fixture.business.learning.topics.resolve('Agent');
  const session = fixture.business.learning.sessions.start({
    userId: 'learner',
    topicId: topic.id,
    originalRequest: '学习 Agent',
    availableMinutes: 20,
    goal: '理解工具执行',
    operationId: 'question-session',
  });
  fixture.business.writes.appendStep({
    userId: 'learner',
    chatId: fixture.chat.id,
    sessionId: session.id,
    operationId: 'original-question',
    sequence: 0,
    kind: 'question',
    content: 'Runtime 执行工具前为什么要校验？',
    assessmentLevel: 1,
    references: result.evidence,
  });
  return fixture.business.learning.context.getSession('learner', session.id);
}

const replyText =
  'Runtime 先校验工具参数，再执行允许的业务操作。\n\n```ts\nconst result = "🚀";\n```';

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: follow-up streams only prose, saves exact references/message and preserves the question`, async () => {
    const fixture = localBusiness();
    try {
      const before = awaitingQuestion(fixture);
      const task = fixture.task('为什么要校验工具参数？');
      const adapter = streamedEngine(name, (request) => {
        if (request === 0) {
          return followUpRoute();
        }
        return { kind: 'final', text: replyText };
      });
      const recorded = recordingHooks();
      const savedBeforePreview: number[] = [];
      const originalPreview = recorded.hooks.preview!;
      recorded.hooks.preview = (preview) => {
        savedBeforePreview.push(assistants(fixture, task).length);
        return originalPreview(preview);
      };
      const runner = createChatRunner(fixture.business, adapter.engine);
      const result = await runner(
        task,
        '为什么要校验工具参数？',
        before.session.id,
        recorded.hooks,
        new AbortController().signal,
      );
      assert.equal(result.success, true);
      assert.equal(result.outcome, 'reply');
      assert.equal(adapter.requests(), 2);
      assert.ok(recorded.previews.length > 1);
      assert.equal(
        savedBeforePreview.every((count) => count === 0),
        true,
      );
      assert.equal(
        recorded.previews.every((preview) => replyText.startsWith(preview.text)),
        true,
      );
      assert.equal(
        recorded.previews.some((preview) => /followUpQuery|availableMinutes/.test(preview.text)),
        false,
      );
      assert.equal(recorded.previews.at(-1)!.text, replyText);
      assert.equal(new Set(recorded.previews.map((preview) => preview.sourceId)).size, 1);
      assert.equal(recorded.discarded.length, 0);
      const saved = assistants(fixture, task);
      assert.equal(saved.length, 1);
      assert.equal(saved[0]!.content, replyText);
      assert.ok(saved[0]!.references.length);
      assert.deepEqual(recorded.saved, [
        { sourceId: recorded.previews[0]!.sourceId, messageId: saved[0]!.id },
      ]);
      const evidenceKeys = new Set(
        before.currentStep!.references.map(
          (reference) => reference.documentVersionId + ':' + reference.chunkId,
        ),
      );
      assert.equal(
        saved[0]!.references.every((reference) =>
          evidenceKeys.has(reference.documentVersionId + ':' + reference.chunkId),
        ),
        true,
      );
      const after = fixture.business.learning.context.getSession('learner', before.session.id);
      assert.deepEqual(after, before);
      assert.equal(after.currentStep!.status, 'awaiting_answer');
    } finally {
      await fixture.close();
    }
  });

  test(`${name}: failing preview/save observers do not change a follow-up or repeat the model`, async () => {
    const fixture = localBusiness();
    try {
      const before = awaitingQuestion(fixture);
      const task = fixture.task('解释下校验');
      const adapter = streamedEngine(name, (request) => {
        if (request === 0) {
          return followUpRoute();
        }
        return { kind: 'final', text: replyText };
      });
      const recorded = recordingHooks();
      let previewCalls = 0;
      recorded.hooks.preview = () => {
        previewCalls += 1;
        throw new Error('preview observer failed');
      };
      recorded.hooks.saved = () => {
        throw new Error('save observer failed');
      };
      const result = await createChatRunner(fixture.business, adapter.engine)(
        task,
        '解释下校验',
        before.session.id,
        recorded.hooks,
        new AbortController().signal,
      );
      assert.equal(result.success, true);
      assert.equal(adapter.requests(), 2);
      assert.ok(previewCalls > 0);
      assert.equal(assistants(fixture, task).length, 1);
      assert.equal(assistants(fixture, task)[0]!.content, replyText);
      assert.deepEqual(
        fixture.business.learning.context.getSession('learner', before.session.id),
        before,
      );
    } finally {
      await fixture.close();
    }
  });
}

test('no-evidence follow-up saves the existing whole-message explanation without a prose call', async () => {
  const fixture = localBusiness();
  try {
    const task = fixture.task('解释不存在的资料');
    const adapter = streamedEngine('manual', () => followUpRoute('zzzzxnonexistentqv837468291'));
    const recorded = recordingHooks();
    const result = await createChatRunner(fixture.business, adapter.engine)(
      task,
      '解释不存在的资料',
      null,
      recorded.hooks,
      new AbortController().signal,
    );
    assert.equal(result.success, true);
    assert.equal(result.outcome, 'no_evidence');
    assert.equal(adapter.requests(), 1);
    assert.equal(recorded.previews.length, 0);
    assert.equal(recorded.saved.length, 0);
    assert.equal(recorded.savedCount(), 1);
    const saved = assistants(fixture, task);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.content, '当前资料中没有可用证据，请补充主题或资料后再试。');
    assert.equal(saved[0]!.references.length, 0);
  } finally {
    await fixture.close();
  }
});

test('an invalid final follow-up action discards generated prose and saves no formal reply', async () => {
  const fixture = localBusiness();
  try {
    const before = awaitingQuestion(fixture);
    const task = fixture.task('解释校验');
    const adapter = streamedEngine('manual', (request) => {
      if (request === 0) {
        return followUpRoute();
      }
      return {
        kind: 'tools',
        calls: [{ callId: 'forbidden', name: 'save_step', arguments: { content: 'not allowed' } }],
      };
    });
    const model: Model = async (context, signal, onDelta, onToolDelta) => {
      if (context.system.startsWith('CHAT_FOLLOW_UP')) {
        onDelta?.('这是尚未确认的正文');
      }
      return adapter.engine.model(context, signal, onDelta, onToolDelta);
    };
    const recorded = recordingHooks();
    await assert.rejects(
      createChatRunner(fixture.business, { ...adapter.engine, model })(
        task,
        '解释校验',
        before.session.id,
        recorded.hooks,
        new AbortController().signal,
      ),
      /Expected a complete follow-up reply/,
    );
    assert.equal(adapter.requests(), 2);
    assert.equal(recorded.previews.length, 1);
    assert.equal(recorded.discarded.length, 1);
    assert.equal(recorded.discarded[0]!.sourceId, recorded.previews[0]!.sourceId);
    assert.equal(assistants(fixture, task).length, 0);
    assert.deepEqual(
      fixture.business.learning.context.getSession('learner', before.session.id),
      before,
    );
  } finally {
    await fixture.close();
  }
});

test('a timed-out follow-up discards its source and ignores a callback after the call ended', async () => {
  const fixture = localBusiness();
  try {
    const before = awaitingQuestion(fixture);
    const task = fixture.task('解释校验');
    const adapter = streamedEngine('manual', (request) => {
      if (request === 0) {
        return followUpRoute();
      }
      return { kind: 'final', text: replyText };
    });
    let late: ((text: string) => void) | undefined;
    const model: Model = async (context, signal, onDelta, onToolDelta) => {
      const result = await adapter.engine.model(context, signal, onDelta, onToolDelta);
      if (context.system.startsWith('CHAT_FOLLOW_UP')) {
        late = onDelta;
        return new Promise<ModelAction>(() => {});
      }
      return result;
    };
    const recorded = recordingHooks();
    await assert.rejects(
      createChatRunner(fixture.business, { ...adapter.engine, model }, { modelTimeoutMs: 1000 })(
        task,
        '解释校验',
        before.session.id,
        recorded.hooks,
        new AbortController().signal,
      ),
      (error: unknown) => error instanceof ChatExecutionError && error.code === 'model_timeout',
    );
    assert.ok(recorded.previews.length > 0);
    assert.equal(recorded.discarded.length, 1);
    const previewCount = recorded.previews.length;
    late?.('迟到的模型正文');
    assert.equal(recorded.previews.length, previewCount);
    assert.equal(assistants(fixture, task).length, 0);
    assert.equal(adapter.requests(), 2);
  } finally {
    await fixture.close();
  }
});

test('cancelling a real adapted follow-up stream discards its source and ignores late text', async () => {
  const fixture = localBusiness();
  try {
    const before = awaitingQuestion(fixture);
    const task = fixture.task('解释校验');
    const adapter = streamedEngine('langchain', (request) => {
      if (request === 0) {
        return followUpRoute();
      }
      return { kind: 'final', text: replyText };
    });
    let late: ((text: string) => void) | undefined;
    const model: Model = async (context, signal, onDelta, onToolDelta) => {
      if (context.system.startsWith('CHAT_FOLLOW_UP')) {
        late = onDelta;
      }
      return adapter.engine.model(context, signal, onDelta, onToolDelta);
    };
    const controller = new AbortController();
    const recorded = recordingHooks();
    const originalPreview = recorded.hooks.preview!;
    recorded.hooks.preview = (preview) => {
      const sourceId = originalPreview(preview);
      controller.abort('test_stop');
      return sourceId;
    };
    await assert.rejects(
      createChatRunner(fixture.business, { ...adapter.engine, model })(
        task,
        '解释校验',
        before.session.id,
        recorded.hooks,
        controller.signal,
      ),
    );
    assert.equal(recorded.previews.length, 1);
    assert.equal(recorded.discarded.length, 1);
    assert.equal(recorded.discarded[0]!.reason, 'superseded');
    late?.('迟到的模型正文');
    assert.equal(recorded.previews.length, 1);
    assert.equal(assistants(fixture, task).length, 0);
    assert.equal(adapter.requests(), 2);
    assert.deepEqual(
      fixture.business.learning.context.getSession('learner', before.session.id),
      before,
    );
  } finally {
    await fixture.close();
  }
});
