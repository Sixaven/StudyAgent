import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeChat } from '../../../src/agent/chat/router.js';
import { chatFixture } from '../../support/chat-api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import type { LearningSnapshot } from '../../../src/agent/learning/business-port.js';
import { ChatExecutionError } from '../../../src/application/chat/contracts.js';

test('router binds trusted IDs, distinguishes answer from follow-up and rejects forged identifiers', async () => {
  const f = await chatFixture();
  const system = openBusinessSystem(f.business);
  try {
    const session = system.learning.sessions.start({
      userId: 'alice',
      topicId: 'agent-m4-topic',
      originalRequest: '学习',
      goal: '理解',
      availableMinutes: 20,
      operationId: 'route-test',
    });
    const snapshot = system.learning.context.getSession('alice', session.id);
    const question: LearningSnapshot = {
      ...snapshot,
      currentStep: {
        id: 'trusted-question',
        sessionId: session.id,
        sequence: 0,
        kind: 'question',
        status: 'awaiting_answer',
        content: '谁执行工具？',
        references: [],
        assessmentLevel: 1,
        submission: null,
        createdAt: session.startedAt,
      },
    };
    const route = (value: unknown, current: LearningSnapshot | null = question) =>
      routeChat(
        async () => ({ kind: 'final', text: JSON.stringify(value) }),
        '用户文字',
        current,
        new AbortController().signal,
      );
    assert.equal((await route({ action: 'submit_answer' })).stepId, 'trusted-question');
    assert.equal((await route({ action: 'follow_up' })).action, 'follow_up');
    for (const value of [
      { action: ['submit_answer'] },
      { action: 'submit_answer', stepId: 'forged' },
      { action: 'continue', userId: 'other' },
      { action: 'start', topic: 'Agent', availableMinutes: -1 },
      { action: 'start', topic: 12 },
      { action: 'follow_up', goal: [] },
      { action: 'invented' },
      [],
      null,
    ]) {
      await assert.rejects(
        route(value),
        (error: unknown) =>
          error instanceof ChatExecutionError && error.code === 'route_protocol_error',
      );
    }
    assert.equal((await route({ action: 'submit_answer' }, null)).action, 'clarify');
    assert.equal((await route({ action: 'start' }, null)).clarificationReason, 'missing_topic');
    assert.equal((await route({ action: 'clarify' })).clarificationReason, 'intent_unclear');
    for (const status of [
      'in_progress',
      'awaiting_answer',
      'interrupted',
      'failed',
      'completed',
    ] as const) {
      const current = { ...question, session: { ...question.session, status } };
      const proposed = await route({ action: 'start', topic: 'Agent' }, current);
      assert.equal(proposed.action, status === 'completed' ? 'start' : 'clarify');
      if (status !== 'completed') {
        assert.equal(proposed.clarificationReason, 'action_conflict');
        assert.equal(proposed.pendingAction, 'start');
      }
      assert.equal((await route({ action: 'continue' }, current)).action, 'continue');
      assert.equal(
        (await route({ action: 'switch_topic', topic: 'Agent' }, current)).action,
        'switch_topic',
      );
      assert.equal(
        (await route({ action: 'submit_answer' }, current)).action,
        status === 'completed' ? 'clarify' : 'submit_answer',
      );
    }
    assert.equal(
      (await route({ action: 'submit_answer' }, snapshot)).clarificationReason,
      'action_conflict',
    );
    assert.equal(
      (await route({ action: 'continue' }, null)).clarificationReason,
      'action_conflict',
    );
    assert.equal(
      (await route({ action: 'switch_topic', topic: 'Agent' }, null)).clarificationReason,
      'action_conflict',
    );
    const start = await route({ action: 'start', topic: 'Agent' }, null);
    assert.equal(start.availableMinutes, 20);
    assert.equal(start.defaultMinutes, true);
  } finally {
    await system.close();
    await f.close();
  }
});

test('unknown topic clarifies without creating a session; switch only changes pointer after success', async () => {
  const f = await chatFixture();
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    const system = openBusinessSystem(f.business);
    const { createChatReadUnit } = await import('../../../src/bootstrap/chat/api.js');
    const unit = createChatReadUnit(system);
    const pointer = () =>
      unit.run((work) =>
        work.tasks.getPointer({ userId: 'alice', chatId: work.getOrCreateChat('alice').id }),
      );
    const original = pointer().currentSessionId;
    const missing = await f.finished((await f.post('切换：不存在的主题')).data.task.taskId);
    assert.equal(missing.outcome, 'needs_clarification');
    assert.equal(pointer().currentSessionId, original);
    system.learning.topics.create({
      id: 'tools-topic',
      name: 'Tools',
      aliases: [],
      parentId: null,
    });
    const switched = await f.finished((await f.post('切换：Tools')).data.task.taskId);
    assert.equal(switched.status, 'completed');
    assert.notEqual(pointer().currentSessionId, original);
    assert.equal(
      system.learning.context.getSession('alice', original!).session.status,
      'awaiting_answer',
    );
    await system.close();
  } finally {
    await f.close();
  }
});
