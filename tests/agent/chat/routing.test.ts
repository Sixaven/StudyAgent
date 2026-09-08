import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeChat, routingTopics } from '../../../src/agent/chat/router.js';
import { chatFixture } from '../../support/chat-api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import type { LearningSnapshot } from '../../../src/agent/learning/business-port.js';
import { ChatExecutionError } from '../../../src/application/chat/contracts.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { createChatReadUnit } from '../../../src/bootstrap/chat/api.js';
import { randomUUID } from 'node:crypto';

test('routing candidates are bounded and teach separate canonical topic and learning goal', async () => {
  const topic = { id: 'mcp', name: 'MCP', aliases: ['模型上下文协议'], parentId: null };
  const candidates = routingTopics({ topics: [topic], nextAfterId: null }, 11264);
  const route = await routeChat(
    async (context) => {
      const message = context.messages[0]!;
      assert.equal(message.role, 'user');
      const input = JSON.parse(message.role === 'user' ? message.text : '{}');
      assert.deepEqual(input.topics, [{ name: 'MCP', aliases: ['模型上下文协议'] }]);
      assert.equal(input.topicsTruncated, false);
      assert.equal(input.text, '我想学习 MCP 的原理');
      assert.match(context.system, /goal 单独保留/);
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'start',
          topic: 'MCP',
          goal: '理解 MCP 的原理',
          availableMinutes: 30,
        }),
      };
    },
    '我想学习 MCP 的原理',
    null,
    new AbortController().signal,
    undefined,
    undefined,
    candidates,
  );
  assert.equal(route.topic, 'MCP');
  assert.equal(route.goal, '理解 MCP 的原理');
  assert.equal(route.availableMinutes, 30);

  assert.equal(routingTopics({ topics: [topic], nextAfterId: 'mcp' }, 11264).truncated, true);
  assert.deepEqual(routingTopics({ topics: [topic], nextAfterId: null }, 1), {
    topics: [],
    truncated: true,
  });
  const oversized = { ...topic, name: '超长主题'.repeat(1000) };
  assert.deepEqual(routingTopics({ topics: [oversized, topic], nextAfterId: null }, 11264), {
    topics: [topic],
    truncated: true,
  });
  const many = Array.from({ length: 21 }, (_, index) => ({
    ...topic,
    id: String(index),
    name: String(index),
    aliases: [],
  }));
  assert.equal(routingTopics({ topics: many, nextAfterId: null }, 11264).topics.length, 20);
  assert.equal(routingTopics({ topics: many, nextAfterId: null }, 11264).truncated, true);
});

test('MCP alias routes to a trusted topic, preserves goal, and retry does not reroute after catalog changes', async () => {
  let routingCalls = 0;
  const fixture = await chatFixture(async (context) => {
    if (context.system.startsWith('CHAT_ROUTER')) {
      routingCalls += 1;
      const message = context.messages[0]!;
      const input = JSON.parse(message.role === 'user' ? message.text : '{}');
      assert.ok(input.topics.some((topic: { name: string }) => topic.name === 'MCP'));
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'start',
          topic: '模型上下文协议',
          goal: '理解 MCP 的原理',
          availableMinutes: 30,
        }),
      };
    }
    throw new Error('Controlled teaching failure after session creation');
  });
  const system = openBusinessSystem(fixture.business);
  try {
    system.learning.topics.prepare({
      id: 'mcp',
      name: 'MCP',
      aliases: ['模型上下文协议'],
      parentId: null,
    });
    const accepted = await fixture.post('我想学习 MCP 的原理');
    const failed = await fixture.finished(accepted.data.task.taskId);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.canRetry, true);
    const unit = createChatReadUnit(system);
    const original = unit.run((work) => {
      const chat = work.getOrCreateChat('alice');
      return work.tasks.getTask({ userId: 'alice', chatId: chat.id }, failed.taskId)!;
    });
    assert.equal(original.action?.topic, 'mcp');
    const session = system.learning.context.getSession(
      'alice',
      original.action!.sessionId!,
    ).session;
    assert.equal(session.topicId, 'mcp');
    assert.equal(session.goal, '理解 MCP 的原理');
    assert.equal(session.originalRequest, '我想学习 MCP 的原理');

    system.learning.topics.prepare(
      { id: 'mcp', name: 'MCP Protocol', aliases: [], parentId: null },
      true,
    );
    const response = await fetch(fixture.base + '/tasks/' + failed.taskId + '/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID() }),
    });
    assert.equal(response.status, 202);
    const body = (await response.json()) as { data: { taskId: string } };
    await fixture.finished(body.data.taskId);
    assert.equal(routingCalls, 1);
    assert.equal(
      system.learning.context.getProfile({ userId: 'alice', topicId: 'mcp' }).sessions.length,
      1,
    );
  } finally {
    await system.close();
    await fixture.close();
  }
});

test('ambiguous and out-of-page topics clarify without creating a learning session', async () => {
  let proposedTopic = 'shared';
  const script = createChatScript();
  const fixture = await chatFixture(async (context, signal) => {
    if (context.system.startsWith('CHAT_ROUTER')) {
      return { kind: 'final', text: JSON.stringify({ action: 'start', topic: proposedTopic }) };
    }
    return script(context, signal);
  });
  const system = openBusinessSystem(fixture.business);
  try {
    for (let index = 0; index < 22; index += 1) {
      system.learning.topics.create({
        id: `topic-${String(index).padStart(2, '0')}`,
        name: `Topic ${index}`,
        aliases: index < 2 ? ['shared'] : [],
        parentId: null,
      });
    }
    const ambiguous = await fixture.finished(
      (await fixture.post('开始学习 shared')).data.task.taskId,
    );
    assert.equal(ambiguous.outcome, 'needs_clarification');
    assert.ok(ambiguous.savedMessages.some((message) => message.content.includes('对应多个主题')));
    assert.ok(
      ambiguous.savedMessages.some((message) => message.content.includes('本次可选规范主题')),
    );
    proposedTopic = 'Topic 21';
    const outside = await fixture.finished(
      (await fixture.post('开始学习 Topic 21')).data.task.taskId,
    );
    assert.equal(outside.outcome, 'needs_clarification');
    assert.ok(
      outside.savedMessages.some((message) => message.content.includes('并非完整主题目录')),
    );
    assert.equal(
      system.learning.context.getProfile({ userId: 'alice', topicId: 'topic-21' }).sessions.length,
      0,
    );
  } finally {
    await system.close();
    await fixture.close();
  }
});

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
