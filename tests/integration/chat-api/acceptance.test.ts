import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { chatFixture } from '../../support/chat-api.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { createChatReadUnit, openChatApi } from '../../../src/bootstrap/chat/api.js';
import { ChatAcceptance } from '../../../src/application/chat/services/acceptance.js';
import { ChatQueries } from '../../../src/application/chat/services/queries.js';
import type { ChatWriteUnit } from '../../../src/application/chat/ports.js';

test('real HTTP accepts once, preserves raw text, replays before busy and never executes GET', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const f = await chatFixture(async () => {
    calls += 1;
    await gate;
    return { kind: 'final', text: '{"action":"clarify"}' };
  });
  try {
    const requestId = randomUUID();
    const first = await f.post('  没想好😀  ', requestId);
    assert.equal(first.response.status, 202);
    assert.equal(first.data.userMessage.content, '  没想好😀  ');
    const repeat = await f.post('  没想好😀  ', requestId);
    assert.equal(repeat.response.status, 200);
    assert.equal(repeat.data.task.taskId, first.data.task.taskId);
    assert.equal((await f.post('不同内容', requestId)).error.code, 'request_conflict');
    assert.equal((await f.post('另一条消息')).error.code, 'busy');
    assert.equal((await fetch(f.base + '/chat/requests/' + requestId)).status, 200);
    const chat = (await (await fetch(f.base + '/chat')).json()) as {
      data: { messages: unknown[] };
    };
    assert.equal(chat.data.messages.length, 1);
    assert.equal(calls, 1);
    release();
    const final = await f.finished(first.data.task.taskId);
    assert.equal(final.status, 'completed');
    assert.equal(final.outcome, 'needs_clarification');
    assert.equal(final.savedMessages.length, 2);
    assert.ok(final.revision > first.data.task.revision);
    const replay = await f.post('  没想好😀  ', requestId);
    assert.equal(replay.data.task.revision, final.revision);
    assert.equal(calls, 1);
  } finally {
    release();
    await f.close();
  }
});

test('invalid UUID, shape, empty/oversized text and invalid JSON rejected before acceptance', async () => {
  const f = await chatFixture();
  try {
    for (const text of ['', ' \n ', '😀'.repeat(2001)]) {
      assert.equal((await f.post(text)).response.status, 400);
    }
    assert.equal((await f.post('合法文字', 'not-a-uuid')).response.status, 400);
    for (const body of [
      '{',
      JSON.stringify({ requestId: randomUUID(), text: 'test', sessionId: 'forged' }),
    ]) {
      assert.equal(
        (
          await fetch(f.base + '/chat/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          })
        ).status,
        400,
      );
    }
    const chat = (await (await fetch(f.base + '/chat')).json()) as {
      data: { messages: unknown[] };
    };
    assert.equal(chat.data.messages.length, 0);
    const valid = await f.post('😀'.repeat(2000));
    assert.equal(valid.response.status, 202);
    assert.equal((await f.finished(valid.data.task.taskId)).outcome, 'needs_clarification');
  } finally {
    await f.close();
  }
});

test('learning, display, follow-up and evaluation use original task artifacts', async () => {
  const f = await chatFixture();
  try {
    const start = await f.post('学习 Agent');
    const question = await f.finished(start.data.task.taskId);
    assert.equal(question.status, 'completed');
    assert.ok(question.savedMessages.some((m) => m.content.includes('20 分钟')));
    const originalQuestion = question.savedMessages.find((m) => m.content.includes('演示题'))!;
    assert.ok(originalQuestion);
    const display = await f.post('继续');
    const shown = await f.finished(display.data.task.taskId);
    assert.equal(shown.outcome, 'display');
    assert.ok(
      shown.savedMessages.some(
        (m) => m.messageId === originalQuestion.messageId && m.taskId === start.data.task.taskId,
      ),
    );
    const follow = await f.post('追问：Runtime 是什么？');
    const followed = await f.finished(follow.data.task.taskId);
    assert.equal(followed.status, 'completed');
    assert.equal(followed.savedMessages.filter((m) => m.role === 'assistant').length, 1);
    const inspect = openBusinessSystem(f.business);
    const unit = createChatReadUnit(inspect);
    const current = unit.run(
      (work) =>
        work.tasks.getPointer({ userId: 'alice', chatId: question.chatId }).currentSessionId,
    )!;
    assert.equal(
      inspect.learning.context.getSession('alice', current).currentStep?.status,
      'awaiting_answer',
    );
    await inspect.close();
    const answer = await f.post('回答：Runtime 执行工具。');
    const evaluated = await f.finished(answer.data.task.taskId);
    assert.equal(evaluated.status, 'completed');
    assert.ok(evaluated.savedMessages.some((m) => m.content.includes('演示预设评价')));
    assert.equal(evaluated.savedMessages.filter((m) => m.role === 'user').length, 1);
    assert.ok(
      evaluated.savedMessages.some(
        (m) => m.messageId === originalQuestion.messageId && m.requestId === start.requestId,
      ),
    );
    assert.ok(
      evaluated.savedMessages
        .filter((m) => m.content.includes('演示预设评价'))
        .every((m) => m.requestId === answer.requestId),
    );
  } finally {
    await f.close();
  }
});

test('evaluation persists when subsequent model generation fails', async () => {
  const script = createChatScript();
  const f = await chatFixture(async (context, signal) => {
    if (
      context.messages.some(
        (m) =>
          m.role === 'tool' &&
          m.observation.toolName === 'submit_evaluation' &&
          m.observation.result.status === 'success',
      )
    ) {
      throw new Error('simulated provider failure');
    }
    return script(context, signal);
  });
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    const answer = await f.post('回答：Runtime。');
    const result = await f.finished(answer.data.task.taskId);
    assert.equal(result.status, 'failed');
    assert.equal(result.runtimeReason, 'model_error');
    assert.ok(result.savedMessages.some((m) => m.content.includes('演示预设评价')));
    assert.equal(result.canRetry, false);
  } finally {
    await f.close();
  }
});

test('every acceptance write failure rolls back user, artifacts, request, task and pointer', async () => {
  const f = await chatFixture();
  const system = openBusinessSystem(f.business);
  try {
    const unit = createChatReadUnit(system);
    const queries = new ChatQueries(unit, 'rollback-user');
    for (const failing of ['appendUser', 'insertTask', 'recordRequest', 'setPointer']) {
      const faulty: ChatWriteUnit = {
        run(callback) {
          return unit.run((work) =>
            callback({
              ...work,
              appendUser(input) {
                const message = work.appendUser(input);
                if (failing === 'appendUser') {
                  throw new Error('injected');
                }
                return message;
              },
              tasks: new Proxy(work.tasks, {
                get(target, key) {
                  const member = Reflect.get(target, key) as unknown;
                  if (typeof member !== 'function') {
                    return member;
                  }
                  return (...args: unknown[]) => {
                    const value: unknown = Reflect.apply(member, target, args);
                    if (key === failing) {
                      throw new Error('injected');
                    }
                    return value;
                  };
                },
              }),
            }),
          );
        },
      };
      let dispatched = false;
      const service = new ChatAcceptance(
        faulty,
        queries,
        'rollback-user',
        () => {
          dispatched = true;
        },
        () => true,
      );
      const requestId = randomUUID();
      assert.throws(() => service.accept({ requestId, text: '学习 Agent' }));
      assert.equal(dispatched, false);
      assert.equal(queries.chat().page.messages.length, 0);
      assert.equal(queries.chat().latestTask, null);
      assert.throws(() => queries.request(requestId));
    }
  } finally {
    await system.close();
    await f.close();
  }
});

test('external deadline bounds a model that ignores cancellation and late output is discarded', async () => {
  let release!: (value: { kind: 'final'; text: string }) => void;
  const f = await chatFixture(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    40,
  );
  try {
    const accepted = await f.post('hello');
    const final = await f.finished(accepted.data.task.taskId);
    assert.equal(final.status, 'failed');
    assert.equal(final.reason, 'deadline');
    assert.equal(final.savedMessages.length, 1);
    release({ kind: 'final', text: '{"action":"clarify"}' });
    assert.equal((await f.finished(accepted.data.task.taskId)).revision, final.revision);
  } finally {
    await f.close();
  }
});

test('startup active record blocks new writes but retains replay and query', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await chatFixture(async () => {
    await gate;
    return { kind: 'final', text: '{"action":"clarify"}' };
  });
  try {
    const first = await f.post('保留的原消息');
    let newCalls = 0;
    const second = await openChatApi({
      userId: 'alice',
      business: f.business,
      port: 0,
      model: async () => {
        newCalls += 1;
        return { kind: 'final', text: '' };
      },
    });
    try {
      assert.equal(second.pendingTaskId, first.data.task.taskId);
      assert.ok(second.address && typeof second.address === 'object');
      const url = `http://127.0.0.1:${second.address.port}/api/v1/chat/messages`;
      const send = (requestId: string) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId, text: '保留的原消息' }),
        });
      assert.equal((await send(randomUUID())).status, 503);
      assert.equal((await send(first.requestId)).status, 200);
      assert.equal(newCalls, 0);
    } finally {
      await second.close();
    }
  } finally {
    release();
    await f.close();
  }
});

test('acceptance invalidates previous retry eligibility and advances its persisted revision', async () => {
  const f = await chatFixture(async () => {
    throw new Error('provider unavailable');
  });
  const system = openBusinessSystem(f.business);
  try {
    const original = await f.post('学习 Agent');
    await f.finished(original.data.task.taskId);
    const unit = createChatReadUnit(system);
    const previous = unit.run((work) => {
      const task = work.tasks.getTask(
        { userId: 'alice', chatId: original.data.task.chatId },
        original.data.task.taskId,
      )!;
      return work.tasks.updateTask({ ...task, canRetry: true }, task.revision);
    });
    const next = await f.post('新请求');
    assert.equal(next.response.status, 202);
    const old = new ChatQueries(unit, 'alice').task(previous.taskId).task;
    assert.equal(old.canRetry, false);
    assert.equal(old.revision, previous.revision + 1);
    assert.equal(old.status, 'failed');
  } finally {
    await system.close();
    await f.close();
  }
});

test('standalone follow-up without evidence saves explanation without a learning session', async () => {
  const f = await chatFixture();
  const system = openBusinessSystem(f.business);
  try {
    const accepted = await f.post('追问：zzzzzznomatch');
    const final = await f.finished(accepted.data.task.taskId);
    assert.equal(final.status, 'completed');
    assert.equal(final.outcome, 'no_evidence');
    assert.equal(final.savedMessages.length, 2);
    const pointer = createChatReadUnit(system).run((work) =>
      work.tasks.getPointer({ userId: 'alice', chatId: final.chatId }),
    );
    assert.equal(pointer.currentSessionId, null);
  } finally {
    await system.close();
    await f.close();
  }
});
