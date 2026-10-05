import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeChat, routingTopics, callChatModel } from '../../../src/agent/chat/routing/router.js';
import { chatFixture } from '../../support/chat-api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import type { LearningSnapshot } from '../../../src/agent/learning/business-port.js';
import { ChatExecutionError } from '../../../src/application/chat/contracts.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { createChatReadUnit, openChatApi } from '../../../src/bootstrap/chat/api.js';
import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import {
  buildRoutingContext,
  chatModelContext,
  followUpModelContext,
} from '../../../src/agent/chat/routing/context.js';
import { demoEvidence } from '../../../fixtures/agent/scenarios.js';
import { createLearningFake } from '../../../scripts/support/agent/learning-fake.js';
import { contextBudget } from '../../../src/agent/context/budget.js';
import type { ChatTurnContext } from '../../../src/application/chat/services/execution.js';
import type { Model } from '../../../src/agent/contracts.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';

test('follow-up skips three oversized candidates, deduplicates sources and reports an honest empty budget', async () => {
  const huge = Array.from({ length: 3 }, (_, index) => ({
    ...demoEvidence,
    chunkId: 'huge-' + index,
    text: 'x'.repeat(20000),
  }));
  const conversation = {
    text: 'Explain',
    current: null,
    pending: null,
    history: [{ role: 'user' as const, text: 'old'.repeat(3000) }],
    historyTruncated: false,
  };
  const candidates = [...huge, demoEvidence, structuredClone(demoEvidence)];
  const before = structuredClone(candidates);
  const selected = followUpModelContext('Answer with evidence', conversation, candidates, 3000);
  assert.deepEqual(selected.evidence, [demoEvidence]);
  assert.deepEqual(candidates, before);
  assert.equal(selected.context.budget.evidenceSelection[0]!.skipped.length, 3);
  assert.ok(selected.context.budget.estimatedInput <= 3000);
  assert.ok(selected.context.budget.removed.length);
  const empty = followUpModelContext('Answer', { ...conversation, history: [] }, huge, 3000);
  assert.equal(empty.evidence.length, 0);
  assert.ok(empty.context.budget.estimatedInput <= 3000);
  const overflow = followUpModelContext(
    'Answer',
    { ...conversation, text: 'question'.repeat(2000) },
    [demoEvidence],
    3000,
  );
  let calls = 0;
  await assert.rejects(
    callChatModel(
      async () => {
        calls += 1;
        return { kind: 'final', text: 'unexpected' };
      },
      overflow.context,
      new AbortController().signal,
      undefined,
      3000,
    ),
    (error: unknown) => error instanceof ChatExecutionError && error.code === 'context_overflow',
  );
  assert.equal(calls, 0);
});

test('routing previews a long step by Unicode code points without changing the business body', () => {
  const business = createLearningFake();
  const session = business.sessions.start({
    userId: 'u',
    topicId: 'agent',
    originalRequest: 'Agent',
    availableMinutes: 20,
    goal: 'Learn',
    operationId: 's',
  });
  const content = '🙂'.repeat(2000);
  business.steps.append({
    userId: 'u',
    sessionId: session.id,
    operationId: 'q',
    sequence: 0,
    kind: 'question',
    content,
    assessmentLevel: 1,
    references: [demoEvidence],
  });
  const snapshot = business.context.getSession('u', session.id);
  const context = buildRoutingContext(snapshot, 'Agent', undefined, 11264);
  assert.equal(Array.from(context.current!.step!.content).length, 400);
  assert.equal(context.current!.step!.contentTruncated, true);
  assert.equal(snapshot.currentStep!.content, content);
  assert.doesNotMatch(JSON.stringify(context), /demo-v1/);
});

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
      body: JSON.stringify({
        requestId: randomUUID(),
        expectedChatId: (
          (await fetch(fixture.base + '/chat').then((r) => r.json())) as {
            data: { chatId: string };
          }
        ).data.chatId,
      }),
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
    assert.equal(
      (await route({ action: 'follow_up', followUpQuery: '谁执行工具？' })).action,
      'follow_up',
    );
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

test('routing history is bounded, drops foreign sessions and trims oldest optional input first', () => {
  const turn: ChatTurnContext = {
    page: {
      messages: Array.from({ length: 8 }, (_, index) => ({
        id: String(index),
        chatId: 'chat',
        sequence: index + 1,
        role: index % 2 ? ('assistant' as const) : ('user' as const),
        format: 'plain',
        content: '消息' + index,
        createdAt: '2026-09-09T00:00:00Z',
        references: [],
        origin: { kind: 'local', requestId: null, taskId: null, draftId: null },
      })),
      links: [{ messageId: '4', sessionId: 'old', stepId: null, kind: 'context' }],
      nextBeforeSequence: 1,
      chatVersion: 1,
    },
    previousAction: {
      action: 'clarify',
      sessionId: 'old',
      stepId: null,
      topic: 'Old',
      availableMinutes: 30,
      goal: '旧目标',
      pendingAction: 'start',
    },
  };
  const context = buildRoutingContext(null, null, turn, 11264);
  assert.deepEqual(
    context.history.map((message) => message.text),
    ['消息5', '消息6', '消息7'],
  );
  assert.equal(context.pending, null);
  assert.equal(context.historyTruncated, true);
  const minimal = chatModelContext('system', { ...context, history: [], text: '当前输入' }, 11264);
  const inputLimit = contextBudget().cost(minimal);
  const limited = chatModelContext('system', { ...context, text: '当前输入' }, inputLimit);
  assert.ok(contextBudget(inputLimit).cost(limited) <= inputLimit);
  const limitedMessage = limited.messages[0]!;
  const payload = JSON.parse(limitedMessage.role === 'user' ? limitedMessage.text : '{}');
  assert.equal(payload.text, '当前输入');
  assert.ok(payload.history.length < 3);
  assert.equal(payload.historyTruncated, true);

  const long = {
    ...turn,
    page: {
      ...turn.page,
      links: [],
      messages: turn.page.messages.map((message) => ({ ...message, content: '长'.repeat(2000) })),
    },
  };
  assert.equal(buildRoutingContext(null, null, long, 11264).history.length, 0);
});

test('clarification slots survive multiple turns and restart; canonical MCP retains goal and duration', async () => {
  let calls = 0;
  const model: Model = async (context) => {
    if (!context.system.startsWith('CHAT_ROUTER')) {
      throw new Error('Controlled stop after verifying created session');
    }
    calls += 1;
    const message = context.messages[0]!;
    const input = JSON.parse(message.role === 'user' ? message.text : '{}');
    assert.ok(input.history.every((item: { text: string }) => item.text !== input.text));
    if (calls === 1) {
      assert.equal(input.pending, null);
      assert.deepEqual(input.history, []);
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'start',
          topic: null,
          availableMinutes: 30,
          goal: '理解协议原理',
        }),
      };
    }
    assert.equal(input.pending.action, 'start');
    assert.equal(input.pending.availableMinutes, 30);
    assert.equal(input.pending.goal, '理解协议原理');
    assert.equal(input.history[0].text, '想学习协议原理，30分钟');
    if (calls === 2) {
      assert.equal(input.history.length, 2);
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'start',
          topic: '不确定的协议',
          availableMinutes: 30,
          goal: '理解协议原理',
        }),
      };
    }
    assert.equal(input.text, '那就 MCP');
    assert.equal(input.history.length, 4);
    assert.equal(input.pending.reason, 'topic_not_found');
    return {
      kind: 'final',
      text: JSON.stringify({
        action: 'start',
        topic: 'MCP',
        availableMinutes: 30,
        goal: '理解协议原理',
      }),
    };
  };
  const fixture = await chatFixture(model);
  const system = openBusinessSystem(fixture.business);
  let restarted: Awaited<ReturnType<typeof openChatApi>> | undefined;
  try {
    system.learning.topics.create({ id: 'mcp', name: 'MCP', aliases: [], parentId: null });
    for (const text of ['想学习协议原理，30分钟', '一种协议']) {
      const task = await fixture.finished((await fixture.post(text)).data.task.taskId);
      assert.equal(task.outcome, 'needs_clarification');
    }
    await fixture.api.close();
    restarted = await openChatApi({ userId: 'alice', port: 0, business: fixture.business, model });
    assert.ok(restarted.address && typeof restarted.address === 'object');
    const response = await fetch(
      `http://127.0.0.1:${restarted.address.port}/api/v1/chat/messages`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          expectedChatId: fixture.chatId,
          text: '那就 MCP',
        }),
      },
    );
    assert.equal(response.status, 202);
    const accepted = (await response.json()) as { data: { task: { taskId: string } } };
    for (let count = 0; count < 100; count += 1) {
      const state = await fetch(
        `http://127.0.0.1:${restarted.address.port}/api/v1/tasks/${accepted.data.task.taskId}`,
      );
      const body = (await state.json()) as { data: { status: string } };
      if (!['running', 'stopping'].includes(body.data.status)) {
        break;
      }
      await setTimeout(10);
    }
    assert.equal(calls, 3);
    const unit = createChatReadUnit(system);
    const task = unit.run((work) => {
      const chat = work.getOrCreateChat('alice');
      return work.tasks.getTask({ userId: 'alice', chatId: chat.id }, accepted.data.task.taskId)!;
    });
    assert.equal(task.action?.action, 'start');
    assert.equal(task.action?.topic, 'mcp');
    const session = system.learning.context.getSession('alice', task.action!.sessionId!).session;
    assert.equal(session.availableMinutes, 30);
    assert.equal(session.goal, '理解协议原理');
    assert.equal(session.originalRequest, '那就 MCP');
  } finally {
    await restarted?.close();
    await system.close();
    await fixture.close();
  }
});

for (const engine of ['manual', 'langchain'] as const) {
  test(`${engine}: follow-up resolves a referent with history and preserves the awaiting question`, async () => {
    const script = createChatScript();
    let followUps = 0;
    const fixture = await chatFixture(
      createScriptEngine(engine, async (context, signal) => {
        const message = context.messages[0]!;
        if (context.system.startsWith('CHAT_ROUTER')) {
          const input = JSON.parse(message.role === 'user' ? message.text : '{}');
          if (input.text === '它是什么意思') {
            assert.equal(input.current.topic, 'Agent');
            assert.equal(input.current.step.kind, 'question');
            assert.equal(input.current.step.status, 'awaiting_answer');
            assert.ok(
              input.history.some((item: { text: string }) => item.text.includes('工具调用')),
            );
            return {
              kind: 'final',
              text: JSON.stringify({
                action: 'follow_up',
                followUpQuery: 'Agent Runtime 执行工具调用的职责是什么',
              }),
            };
          }
        }
        if (context.system.startsWith('CHAT_FOLLOW_UP')) {
          followUps += 1;
          const input = JSON.parse(message.role === 'user' ? message.text : '{}');
          assert.equal(input.text, '它是什么意思');
          assert.equal(input.query, 'Agent Runtime 执行工具调用的职责是什么');
          assert.equal(input.current.step.status, 'awaiting_answer');
          assert.ok(input.history.length > 0 && input.history.length <= 6);
          assert.ok(input.evidence.length > 0);
        }
        return script(context, signal);
      }),
    );
    const system = openBusinessSystem(fixture.business);
    try {
      const started = await fixture.finished((await fixture.post('学习 Agent')).data.task.taskId);
      assert.equal(started.status, 'completed');
      const unit = createChatReadUnit(system);
      const sessionId = unit.run((work) => {
        const chat = work.getOrCreateChat('alice');
        return work.tasks.getPointer({ userId: 'alice', chatId: chat.id }).currentSessionId!;
      });
      const before = system.learning.context.getSession('alice', sessionId);
      const answered = await fixture.finished(
        (await fixture.post('它是什么意思')).data.task.taskId,
      );
      assert.equal(answered.status, 'completed');
      assert.equal(answered.outcome, 'reply');
      assert.equal(followUps, 1);
      const after = system.learning.context.getSession('alice', sessionId);
      assert.equal(after.currentStep!.id, before.currentStep!.id);
      assert.equal(after.currentStep!.status, 'awaiting_answer');
      assert.equal(after.nextSequence, before.nextSequence);
    } finally {
      await system.close();
      await fixture.close();
    }
  });
}

test('unresolved reference clarifies without retrieval; standalone AI follow-up needs no session', async () => {
  let answerCalls = 0;
  const script = createChatScript();
  const fixture = await chatFixture(async (context, signal) => {
    if (context.system.startsWith('CHAT_ROUTER')) {
      const message = context.messages[0]!;
      const input = JSON.parse(message.role === 'user' ? message.text : '{}');
      assert.equal(input.current, null);
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'follow_up',
          followUpQuery: input.text === '它呢' ? null : 'Agent Runtime 工具调用',
        }),
      };
    }
    answerCalls += 1;
    return script(context, signal);
  });
  try {
    const unclear = await fixture.finished((await fixture.post('它呢')).data.task.taskId);
    assert.equal(unclear.outcome, 'needs_clarification');
    assert.equal(answerCalls, 0);
    const standalone = await fixture.finished(
      (await fixture.post('Agent Runtime 是什么')).data.task.taskId,
    );
    assert.equal(standalone.outcome, 'reply');
    assert.equal(answerCalls, 1);
  } finally {
    await fixture.close();
  }
});

test('explicit current slots override pending data and legacy clarification fields remain optional', async () => {
  const conversation = buildRoutingContext(
    null,
    null,
    {
      page: { messages: [], links: [], nextBeforeSequence: null, chatVersion: 0 },
      previousAction: {
        action: 'clarify',
        sessionId: null,
        stepId: null,
        topic: 'MCP',
        availableMinutes: 30,
        goal: '理解协议原理',
      },
    },
    11264,
  );
  assert.equal(conversation.pending!.action, null);
  assert.equal(conversation.pending!.reason, 'intent_unclear');
  const action = await routeChat(
    async (context) => {
      const message = context.messages[0]!;
      const data = JSON.parse(message.role === 'user' ? message.text : '{}');
      assert.equal(data.pending.topic, 'MCP');
      assert.equal(data.text, '改学 Agent 实践，10分钟');
      assert.match(context.system, /当前 text 优先于历史/);
      return {
        kind: 'final',
        text: JSON.stringify({
          action: 'start',
          topic: 'Agent',
          availableMinutes: 10,
          goal: '实践',
        }),
      };
    },
    '改学 Agent 实践，10分钟',
    null,
    new AbortController().signal,
    undefined,
    undefined,
    undefined,
    conversation,
  );
  assert.equal(action.topic, 'Agent');
  assert.equal(action.availableMinutes, 10);
  assert.equal(action.goal, '实践');
  for (const followUpQuery of [42, '超'.repeat(501), []]) {
    await assert.rejects(
      routeChat(
        async () => ({
          kind: 'final',
          text: JSON.stringify({ action: 'follow_up', followUpQuery }),
        }),
        '它呢',
        null,
        new AbortController().signal,
      ),
      (error: unknown) =>
        error instanceof ChatExecutionError && error.code === 'route_protocol_error',
    );
  }
});

test('an unseparated MCP goal receives a specific unknown-topic reply instead of creating a topic', async () => {
  const fixture = await chatFixture(async () => ({
    kind: 'final',
    text: JSON.stringify({ action: 'start', topic: 'MCP的原理', goal: null }),
  }));
  const system = openBusinessSystem(fixture.business);
  try {
    system.learning.topics.create({ id: 'mcp', name: 'MCP', aliases: [], parentId: null });
    const result = await fixture.finished((await fixture.post('学习 MCP 的原理')).data.task.taskId);
    assert.equal(result.outcome, 'needs_clarification');
    assert.ok(
      result.savedMessages.some((message) => message.content.includes('未找到已有主题“MCP的原理”')),
    );
    assert.equal(
      system.learning.context.getProfile({ userId: 'alice', topicId: 'mcp' }).sessions.length,
      0,
    );
    assert.equal(system.learning.topics.list().topics.length, 2);
  } finally {
    await system.close();
    await fixture.close();
  }
});
