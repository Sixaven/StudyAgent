import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatRunner } from '../../../src/agent/chat/runner.js';
import { chatLearningBusiness } from '../../../src/agent/chat/tools.js';
import { createWriteAssociation } from '../../../src/agent/streaming/write-association.js';
import { createReplyProjector } from '../../../src/agent/streaming/reply-projector.js';
import { createLearningTools } from '../../../src/agent/tools/learning-tools.js';
import type { ToolCall, TaskScope } from '../../../src/agent/contracts.js';
import { localBusiness, recordingHooks, streamedEngine } from './support/fixtures.js';

const startRoute = {
  kind: 'final' as const,
  text: JSON.stringify({
    action: 'start',
    topic: 'Agent',
    availableMinutes: 20,
    goal: '学习工具循环',
  }),
};

for (const name of ['manual', 'langchain'] as const) {
  test(`${name}: interleaved lesson/question previews commit to their own exact messages`, async () => {
    const fixture = localBusiness();
    try {
      const evidence = fixture.system.knowledge.query.query({
        requestId: 'evidence',
        query: 'Agent',
        count: 3,
        intent: 'learning',
      }).evidence[0]!;
      const evidenceId = evidence.documentVersionId + ':' + evidence.chunkId;
      const task = fixture.task();
      const recorded = recordingHooks();
      let savedBeforePreview = false;
      const preview = recorded.hooks.preview!;
      recorded.hooks.preview = (input) => {
        const artifacts = fixture.business.messages.getArtifacts({
          ...task,
          key: { kind: 'task', id: task.taskId },
        });
        savedBeforePreview ||= artifacts.links.some((link) => link.kind === 'step');
        return preview(input);
      };
      const selected = streamedEngine(name, (request) => {
        if (request === 0) {
          return startRoute;
        }
        if (request === 1) {
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'search',
                name: 'search_evidence',
                arguments: { query: 'Agent', count: 3 },
              },
            ],
          };
        }
        assert.equal(request, 2);
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'lesson',
              name: 'save_step',
              arguments: {
                kind: 'explanation',
                content: 'Agent 通过工具调用执行受控能力。🙂',
                evidenceIds: [evidenceId],
              },
            },
            {
              callId: 'question',
              name: 'save_step',
              arguments: {
                kind: 'question',
                content: '工具调用前为什么要校验参数？',
                assessmentLevel: 1,
                evidenceIds: [evidenceId],
              },
            },
          ],
        };
      });
      const result = await createChatRunner(fixture.business, selected.engine)(
        task,
        '学习 Agent',
        null,
        recorded.hooks,
        new AbortController().signal,
      );
      assert.equal(result.success, true, JSON.stringify(result));
      assert.equal(savedBeforePreview, false);
      assert.equal(selected.requests(), 3);
      assert.equal(recorded.saved.length, 2);
      const sources = new Set(recorded.previews.map((input) => input.sourceId));
      assert.equal(sources.size, 2);
      assert.equal(recorded.discarded.length, 0);
      const artifacts = fixture.business.messages.getArtifacts({
        ...task,
        key: { kind: 'task', id: task.taskId },
      });
      for (const saved of recorded.saved) {
        const generated = recorded.previews
          .filter((input) => input.sourceId === saved.sourceId)
          .at(-1)!;
        const message = artifacts.messages.find((message) => message.id === saved.messageId)!;
        assert.equal(message.content, generated.text);
        assert.equal(message.origin.draftId, null);
        assert.ok(message.references.length);
      }
      const snapshot = fixture.system.learning.context.getSession(
        task.userId,
        recorded.sessionId()!,
      );
      assert.equal(snapshot.nextSequence, 2);
      assert.equal(snapshot.currentStep?.kind, 'question');
      assert.equal(snapshot.currentStep?.status, 'awaiting_answer');
    } finally {
      await fixture.close();
    }
  });

  test(`${name}: evaluation preview associates only the feedback, not original question/answer`, async () => {
    const fixture = localBusiness();
    try {
      const session = fixture.system.learning.sessions.start({
        userId: 'learner',
        topicId: 'agent-m4-topic',
        originalRequest: 'Agent',
        availableMinutes: 20,
        goal: '学习',
        operationId: 'session',
      });
      const evidence = fixture.system.knowledge.query.query({
        requestId: 'q',
        query: 'Agent',
        count: 1,
        intent: 'learning',
      }).evidence[0]!;
      const question = fixture.system.learning.steps.append({
        userId: 'learner',
        sessionId: session.id,
        operationId: 'question',
        sequence: 0,
        kind: 'question',
        content: '工具调用为什么要校验？',
        assessmentLevel: 1,
        references: [evidence],
      });
      const task = fixture.task('防止越权写入');
      const feedback = '回答正确，校验约束模型可以调用的能力。';
      const recorded = recordingHooks();
      const selected = streamedEngine(name, (request) => {
        if (request === 0) {
          return {
            kind: 'final',
            text: JSON.stringify({
              action: 'submit_answer',
              topic: null,
              availableMinutes: null,
              goal: null,
            }),
          };
        }
        if (request === 1) {
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'evaluation',
                name: 'submit_evaluation',
                arguments: { result: 'correct', feedback },
              },
            ],
          };
        }
        return { kind: 'final', text: '评价已保存' };
      });
      await createChatRunner(fixture.business, selected.engine)(
        task,
        '防止越权写入',
        session.id,
        recorded.hooks,
        new AbortController().signal,
      );
      assert.equal(recorded.saved.length, 1);
      const saved = recorded.saved[0]!;
      const artifacts = fixture.business.messages.getArtifacts({
        ...task,
        key: { kind: 'task', id: task.taskId },
      });
      assert.equal(
        artifacts.messages.find((message) => message.id === saved.messageId)!.content,
        feedback,
      );
      assert.ok(
        artifacts.links.some(
          (link) =>
            link.messageId === saved.messageId &&
            link.stepId === question.id &&
            link.kind === 'evaluation',
        ),
      );
      assert.ok(artifacts.messages.some((message) => message.content === question.content));
      assert.ok(artifacts.messages.some((message) => message.content === '防止越权写入'));
      assert.equal(
        fixture.system.learning.context.getSession(task.userId, session.id).nextSequence,
        1,
      );
    } finally {
      await fixture.close();
    }
  });
}

function boundCall(
  taskId: string,
  round: number,
  call: ToolCall,
  association: ReturnType<typeof createWriteAssociation>,
) {
  const projection = createReplyProjector({
    externalTaskId: taskId,
    runtimeTaskId: 'runtime',
    round,
    allowedTools: ['save_step', 'submit_evaluation'],
    observer: association.observer,
  });
  projection.delta({
    index: 0,
    id: call.callId,
    nameDelta: call.name,
    argumentsDelta: JSON.stringify(call.arguments),
  });
  projection.complete({ kind: 'tools', calls: [call] });
  return projection;
}

test('memo reuses first operation and message after nextSequence advances', async () => {
  const fixture = localBusiness();
  try {
    const session = fixture.system.learning.sessions.start({
      userId: 'learner',
      topicId: 'agent-m4-topic',
      originalRequest: 'Agent',
      availableMinutes: 20,
      goal: '学习',
      operationId: 'session',
    });
    const task = fixture.task();
    const recorded = recordingHooks();
    const association = createWriteAssociation(fixture.business, task, recorded.hooks);
    const scope: TaskScope = {
      userId: task.userId,
      sessionId: session.id,
      requestId: task.requestId,
      action: 'continue',
    };
    const tools = createLearningTools(
      chatLearningBusiness(fixture.business, task, recorded.hooks, association),
      scope,
      undefined,
      association.writes,
    );
    const signal = new AbortController().signal;
    await tools.registry.execute(
      { callId: 'search', name: 'search_evidence', arguments: { query: 'Agent' } },
      { scope, round: 0, operationId: 'unused', signal },
    );
    tools.observeContext({
      system: '',
      messages: [],
      tools: [],
      fragments: tools.evidenceFragments(),
    });
    const id = tools.evidenceFragments()[0]!.id;
    for (const [round, content] of [
      [1, '首次讲解'],
      [2, '后续讲解'],
      [3, '首次讲解'],
    ] as const) {
      const call = {
        callId: 'call-' + round,
        name: 'save_step',
        arguments: { kind: 'explanation', content, evidenceIds: [id] },
      };
      const projection = boundCall(task.taskId, round, call, association);
      const result = await tools.registry.execute(call, {
        scope,
        runtimeTaskId: 'runtime',
        round,
        toolIndex: 0,
        operationId: 'unused',
        signal,
      });
      assert.equal(result.result.status, 'success');
      projection.toolResult(call.callId, true);
      projection.close();
    }
    assert.equal(
      fixture.system.learning.context.getSession(task.userId, session.id).nextSequence,
      2,
    );
    assert.equal(recorded.saved.length, 2);
    assert.equal(recorded.discarded.length, 1);
    assert.equal(recorded.discarded[0]!.reason, 'superseded');
  } finally {
    await fixture.close();
  }
});

test('already evaluated feedback is found beyond first history page and linked without changing origin', async () => {
  const fixture = localBusiness();
  try {
    const session = fixture.system.learning.sessions.start({
      userId: 'learner',
      topicId: 'agent-m4-topic',
      originalRequest: 'Agent',
      availableMinutes: 20,
      goal: '学习',
      operationId: 'session',
    });
    const evidence = fixture.system.knowledge.query.query({
      requestId: 'e',
      query: 'Agent',
      count: 1,
      intent: 'learning',
    }).evidence[0]!;
    const question = fixture.system.learning.steps.append({
      userId: 'learner',
      sessionId: session.id,
      operationId: 'question',
      sequence: 0,
      kind: 'question',
      content: '为什么校验工具？',
      assessmentLevel: 1,
      references: [evidence],
    });
    const original = fixture.task('防止越权');
    const saved = fixture.business.writes.submitEvaluation({
      ...original,
      sessionId: session.id,
      stepId: question.id,
      operationId: 'original-evaluation',
      acceptedUserMessageId: original.userMessageId,
      evaluation: { result: 'correct', feedback: '原反馈' },
    });
    const originalArtifacts = fixture.business.messages.getArtifacts({
      ...original,
      key: { kind: 'task', id: original.taskId },
    });
    const feedbackId = originalArtifacts.links.find(
      (link) => link.kind === 'evaluation',
    )!.messageId;
    const feedbackOrigin = structuredClone(
      saved.messages.find((message) => message.id === feedbackId)!.origin,
    );
    for (let index = 0; index < 105; index += 1) {
      fixture.system.learning.chat.appendUser({
        userId: original.userId,
        chatId: original.chatId,
        operationId: 'history-' + index,
        content: '历史记录 ' + index,
      });
    }
    const current = fixture.task('防止越权');
    const recorded = recordingHooks();
    const association = createWriteAssociation(fixture.business, current, recorded.hooks);
    const scope: TaskScope = {
      userId: current.userId,
      sessionId: session.id,
      requestId: current.requestId,
      action: 'submit_answer',
    };
    const tools = createLearningTools(
      chatLearningBusiness(fixture.business, current, recorded.hooks, association),
      scope,
      { stepId: question.id, answer: '防止越权' },
      association.writes,
    );
    const call = {
      callId: 'reused-evaluation',
      name: 'submit_evaluation',
      arguments: { result: 'incorrect', feedback: '这段新评价不应保存' },
    };
    const projection = boundCall(current.taskId, 1, call, association);
    const result = await tools.registry.execute(call, {
      scope,
      runtimeTaskId: 'runtime',
      round: 1,
      toolIndex: 0,
      operationId: 'unused',
      signal: new AbortController().signal,
    });
    assert.equal(result.result.status, 'success');
    projection.toolResult(call.callId, true);
    projection.close();
    assert.equal(recorded.saved.length, 0);
    assert.equal(recorded.discarded[0]!.reason, 'superseded');
    const reused = fixture.business.messages.getArtifacts({
      ...current,
      key: { kind: 'task', id: current.taskId },
    });
    const feedback = reused.messages.filter((message) => message.role === 'assistant');
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0]!.id, feedbackId);
    assert.deepEqual(feedback[0]!.origin, feedbackOrigin);
    assert.equal(
      fixture.system.learning.context.getSubmission(current.userId, session.id, question.id)!
        .evaluation.feedback,
      '原反馈',
    );
  } finally {
    await fixture.close();
  }
});

test('same operation replay discards duplicate preview while retaining exact first message', async () => {
  const fixture = localBusiness();
  try {
    const session = fixture.system.learning.sessions.start({
      userId: 'learner',
      topicId: 'agent-m4-topic',
      originalRequest: 'Agent',
      availableMinutes: 20,
      goal: '学习',
      operationId: 'session',
    });
    const task = fixture.task();
    const evidence = fixture.system.knowledge.query.query({
      requestId: 'e',
      query: 'Agent',
      count: 1,
      intent: 'learning',
    }).evidence[0]!;
    const recorded = recordingHooks();
    const association = createWriteAssociation(fixture.business, task, recorded.hooks);
    const business = chatLearningBusiness(fixture.business, task, recorded.hooks, association);
    const command = {
      userId: task.userId,
      sessionId: session.id,
      operationId: 'same-operation',
      sequence: 0,
      kind: 'explanation' as const,
      content: '同一讲解',
      references: [evidence],
    };
    for (let round = 1; round <= 2; round += 1) {
      const call = {
        callId: 'call-' + round,
        name: 'save_step',
        arguments: { content: command.content },
      };
      const projection = boundCall(task.taskId, round, call, association);
      association.writes.beforeWrite?.({
        runtimeTaskId: 'runtime',
        round,
        toolIndex: 0,
        callId: call.callId,
        operationId: command.operationId,
        sessionId: session.id,
        kind: 'step',
        reused: false,
      });
      business.steps.append(command);
      projection.toolResult(call.callId, true);
      projection.close();
    }
    assert.equal(recorded.saved.length, 1);
    assert.equal(recorded.discarded.length, 1);
    assert.equal(recorded.discarded[0]!.reason, 'superseded');
    assert.equal(
      fixture.system.learning.context.getSession(task.userId, session.id).nextSequence,
      1,
    );
  } finally {
    await fixture.close();
  }
});
