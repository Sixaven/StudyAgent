import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter, once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { chatFixture } from '../../support/chat-api.js';
import {
  ChatEvents,
  SSE_MAX_BUFFER_BYTES,
  SSE_MAX_FRAME_BYTES,
} from '../../../src/infrastructure/http/chat/events.js';
import { taskDto } from '../../../src/infrastructure/http/chat/dto.js';
import type { TaskView } from '../../../src/application/chat/ports.js';
import type { ChatMessage } from '../../../src/business/learning/index.js';
import { ChatQueries } from '../../../src/application/chat/services/queries.js';
import { createChatReadUnit } from '../../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';

for (const engineName of ['manual', 'langchain'] as const) {
  test(`${engineName}: last-round question delivery commits messages before one successful SSE final`, async () => {
    const script = createChatScript();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let learningCalls = 0;
    const engine = createScriptEngine(engineName, async (context, signal) => {
      if (!context.system.startsWith('CHAT_ROUTER')) {
        learningCalls += 1;
        await gate;
      }
      return script(context, signal);
    });
    const f = await chatFixture({
      ...engine,
      run(input, dependencies, signal) {
        return engine.run(
          input,
          { ...dependencies, limits: { ...dependencies.limits, maxRounds: 2 } },
          signal,
        );
      },
    });
    const system = openBusinessSystem(f.business);
    try {
      const accepted = await f.post('学习 Agent');
      const response = await fetch(f.base + '/tasks/' + accepted.data.task.taskId + '/events');
      const reading = response.text();
      release();
      const frames = await reading;
      const final = await f.finished(accepted.data.task.taskId);
      assert.equal(final.status, 'completed');
      assert.equal(final.runtimeReason, 'completed');
      assert.equal(final.canRetry, false);
      assert.equal(learningCalls, 2);
      assert.equal((frames.match(/event: task_finished/g) ?? []).length, 1);
      assert.ok(frames.indexOf('event: message_saved') < frames.indexOf('event: task_finished'));
      assert.match(frames, /演示题/);
      assert.doesNotMatch(frames, /round_limit/);
      const question = final.savedMessages.find((message) => message.content.startsWith('演示题'))!;
      assert.equal(question.taskId, final.taskId);
      assert.equal(question.requestId, accepted.requestId);
      const scope = { userId: 'alice', chatId: final.chatId };
      const unit = createChatReadUnit(system);
      const stored = unit.run((work) => work.tasks.getTask(scope, final.taskId))!;
      const snapshot = system.learning.context.getSession('alice', stored.action!.sessionId!);
      assert.equal(snapshot.session.status, 'awaiting_answer');
      assert.equal(snapshot.currentStep?.content, question.content);
      const reconnect = await (await fetch(response.url)).text();
      assert.match(reconnect, /task_snapshot/);
      assert.doesNotMatch(reconnect, /event: task_finished/);
      assert.equal((await f.finished((await f.post('继续')).data.task.taskId)).outcome, 'display');
      assert.equal(learningCalls, 2);
    } finally {
      release();
      await system.close();
      await f.close();
    }
  });
}

test('SSE sends Chinese committed messages and external final, reconnect returns terminal snapshot', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await chatFixture(async () => {
    await gate;
    return { kind: 'final', text: '{"action":"clarify"}' };
  });
  try {
    const accepted = await f.post('还没决定');
    const response = await fetch(f.base + '/tasks/' + accepted.data.task.taskId + '/events');
    assert.match(response.headers.get('content-type')!, /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    let text = decoder.decode(first.value, { stream: true });
    assert.match(text, /event: task_snapshot/);
    assert.doesNotMatch(text, /task_finished/);
    release();
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    assert.match(text, /event: message_saved/);
    assert.match(text, /你希望开始学习/);
    assert.match(text, /event: task_finished/);
    assert.doesNotMatch(text, /reply_delta|model_delta|tool_started/);
    const frames = text
      .trim()
      .split('\n\n')
      .filter((frame) => frame.startsWith('id:'));
    frames.forEach((frame, index) => assert.ok(frame.startsWith(`id: ${index + 1}\n`)));
    const savedFrame = frames.find((frame) => frame.includes('event: message_saved'))!;
    const data = JSON.parse(savedFrame.split('\ndata: ')[1]!) as {
      message: { messageId: string };
      taskRevision: number;
    };
    const final = await f.finished(accepted.data.task.taskId);
    assert.ok(final.savedMessages.some((m) => m.messageId === data.message.messageId));
    assert.ok(final.revision > data.taskRevision);
    const reconnected = await (await fetch(response.url)).text();
    assert.match(reconnected, /task_snapshot/);
    assert.doesNotMatch(reconnected, /task_finished|message_saved/);
    assert.equal((await f.post('下一个消息')).response.status, 202);
  } finally {
    release();
    await f.close();
  }
});

test('disconnect does not cancel generation, saved evaluation is included in failed final', async () => {
  const script = createChatScript();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await chatFixture(async (context, signal) => {
    if (
      context.messages.some(
        (m) => m.role === 'tool' && m.observation.toolName === 'submit_evaluation',
      )
    ) {
      await gate;
      throw new Error('provider failed after evaluation');
    }
    return script(context, signal);
  });
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    const answer = await f.post('回答：Runtime。');
    const url = f.base + '/tasks/' + answer.data.task.taskId + '/events';
    const connection = await fetch(url);
    const reader = connection.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /演示预设评价/);
    await reader.cancel();
    const reconnect = await fetch(url);
    const reading = reconnect.text();
    release();
    const frames = await reading;
    assert.match(frames, /task_finished/);
    assert.match(frames, /"status":"failed"/);
    assert.match(frames, /演示预设评价/);
  } finally {
    release();
    await f.close();
  }
});

class FakeResponse extends EventEmitter {
  writableLength = 0;
  frames: string[] = [];
  destroyed = false;
  setHeader() {}
  write(frame: string) {
    this.frames.push(frame);
    return true;
  }
  end() {
    this.emit('close');
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
}

test('snapshot subscription buffers concurrent saves, drops covered versions, bounds slow clients', async () => {
  const f = await chatFixture();
  const system = openBusinessSystem(f.business);
  const events = new ChatEvents();
  try {
    const accepted = await f.post('不明确');
    await f.finished(accepted.data.task.taskId);
    const queries = new ChatQueries(createChatReadUnit(system), 'alice');
    const final = queries.task(accepted.data.task.taskId);
    const message = final.savedMessages.at(-1)!;
    const running = { ...final, task: { ...final.task, status: 'running' as const, revision: 1 } };
    const response = new FakeResponse();
    events.subscribe(final.task.taskId, response as unknown as ServerResponse, {
      task() {
        events.publish({
          type: 'message_saved',
          taskId: final.task.taskId,
          message,
          taskRevision: 2,
        });
        return running;
      },
    });
    assert.match(response.frames[0]!, /task_snapshot/);
    assert.match(response.frames[1]!, /message_saved/);
    const covered = new FakeResponse();
    events.subscribe(final.task.taskId, covered as unknown as ServerResponse, {
      task() {
        events.publish({
          type: 'message_saved',
          taskId: final.task.taskId,
          message,
          taskRevision: 2,
        });
        return { ...running, task: { ...running.task, revision: 2 } };
      },
    });
    assert.equal(covered.frames.length, 1);
    response.writableLength = SSE_MAX_BUFFER_BYTES;
    events.publish({ type: 'task_progress', taskId: final.task.taskId, phase: 'saving' });
    assert.equal(response.destroyed, true);
  } finally {
    events.close();
    await system.close();
    await f.close();
  }
});

function streamView(): TaskView {
  return {
    task: {
      userId: 'alice',
      chatId: 'chat-1',
      taskId: 'task-1',
      requestId: 'request-1',
      kind: 'send',
      userMessageId: 'user-1',
      parentTaskId: null,
      runtimeTaskId: null,
      action: null,
      revision: 1,
      status: 'running',
      outcome: null,
      runtimeReason: null,
      reason: null,
      error: null,
      canRetry: false,
      createdAt: '2026-10-04T00:00:00.000Z',
      updatedAt: '2026-10-04T00:00:00.000Z',
    },
    savedMessages: [],
  };
}

function streamMessage(content = '已保存的正文'): ChatMessage {
  return {
    id: 'assistant-1',
    chatId: 'chat-1',
    sequence: 2,
    role: 'assistant',
    format: 'markdown',
    content,
    createdAt: '2026-10-04T00:00:00.000Z',
    references: [],
    origin: {
      kind: 'interaction',
      requestId: 'request-1',
      taskId: 'task-1',
      draftId: null,
    },
  };
}

function framePayload(frame: string): Record<string, unknown> {
  return JSON.parse(frame.split('\ndata: ')[1]!) as Record<string, unknown>;
}

test('task DTO defaults stream state and exposes only active detached previews', () => {
  const view = streamView();
  assert.equal(taskDto(null), null);
  assert.equal(taskDto(view)!.streamRevision, 0);
  assert.deepEqual(taskDto(view)!.previews, []);
  const preview = { draftId: 'draft-1', order: 0, text: '正在生成', revision: 3 };
  const active = { ...view, streamRevision: 3, previews: [preview] };
  const dto = taskDto(active)!;
  assert.equal(dto.streamRevision, 3);
  assert.deepEqual(dto.previews, [preview]);
  assert.notEqual(dto.previews[0], preview);
  assert.deepEqual(
    taskDto({ ...active, task: { ...view.task, status: 'completed' } })!.previews,
    [],
  );
});

test('snapshot covers preview versions while newer text and equal-task-version commits survive', () => {
  const events = new ChatEvents();
  const view = streamView();
  const message = streamMessage();
  const preview = { draftId: 'draft-1', order: 0, text: '首段', revision: 3 };
  const response = new FakeResponse();
  try {
    events.subscribe(view.task.taskId, response as unknown as ServerResponse, {
      task() {
        events.publish({
          type: 'reply_preview',
          taskId: view.task.taskId,
          taskRevision: 1,
          streamRevision: 2,
          preview: { ...preview, text: '快照已覆盖', revision: 2 },
        });
        events.publish({
          type: 'reply_preview',
          taskId: view.task.taskId,
          taskRevision: 1,
          streamRevision: 4,
          preview: { ...preview, text: '首段及后续', revision: 4 },
        });
        events.publish({
          type: 'reply_discarded',
          taskId: view.task.taskId,
          taskRevision: 1,
          streamRevision: 5,
          draftId: 'draft-other',
          reason: 'tool_rejected',
        });
        events.publish({
          type: 'message_saved',
          taskId: view.task.taskId,
          taskRevision: 1,
          streamRevision: 6,
          committedDraftId: preview.draftId,
          message,
        });
        return { ...view, savedMessages: [message], streamRevision: 3, previews: [preview] };
      },
    });
    assert.deepEqual(
      response.frames.map((frame) => frame.split('\nevent: ')[1]!.split('\n')[0]),
      ['task_snapshot', 'reply_preview', 'reply_discarded', 'message_saved'],
    );
    assert.equal(framePayload(response.frames[1]!).streamRevision, 4);
    const committed = framePayload(response.frames[3]!);
    assert.equal(committed.taskRevision, 1);
    assert.equal(committed.streamRevision, 6);
    assert.equal(committed.committedDraftId, 'draft-1');
    assert.equal((committed.message as { draftId: null }).draftId, null);
    events.publish({
      type: 'reply_preview',
      taskId: view.task.taskId,
      taskRevision: 1,
      streamRevision: 6,
      preview: { ...preview, text: '迟到片段', revision: 6 },
    });
    assert.equal(response.frames.length, 4);
    events.publish({
      type: 'task_finished',
      taskId: view.task.taskId,
      view: { ...view, task: { ...view.task, status: 'completed', revision: 2 } },
    });
    assert.match(response.frames.at(-1)!, /event: task_finished/);
    assert.equal(response.destroyed, false);
    events.publish({ type: 'task_progress', taskId: view.task.taskId, phase: 'saving' });
    assert.equal(response.frames.length, 5);
  } finally {
    events.close();
  }
});

test('unseen committed messages are delivered and old producers receive null preview association', () => {
  const events = new ChatEvents();
  const view = streamView();
  const response = new FakeResponse();
  try {
    events.subscribe(view.task.taskId, response as unknown as ServerResponse, { task: () => view });
    events.publish({
      type: 'message_saved',
      taskId: view.task.taskId,
      taskRevision: 1,
      message: streamMessage(),
    });
    const payload = framePayload(response.frames[1]!);
    assert.equal(payload.streamRevision, 0);
    assert.equal(payload.committedDraftId, null);
    const unrelated = new FakeResponse();
    events.subscribe('different-task', unrelated as unknown as ServerResponse, {
      task: () => ({ ...view, task: { ...view.task, taskId: 'different-task' } }),
    });
    events.publish({ type: 'task_progress', taskId: view.task.taskId, phase: 'searching' });
    assert.equal(unrelated.frames.length, 1);
    const delivered = response.frames.length;
    events.publish({
      type: 'message_saved',
      taskId: view.task.taskId,
      taskRevision: 2,
      message: { ...streamMessage(), chatId: 'different-chat' },
    });
    events.publish({
      type: 'task_finished',
      taskId: view.task.taskId,
      view: {
        ...view,
        task: { ...view.task, taskId: 'different-task', status: 'completed', revision: 2 },
      },
    });
    events.publish({
      type: 'reply_preview',
      taskId: view.task.taskId,
      taskRevision: 1,
      streamRevision: 2,
      preview: { draftId: 'draft-1', order: 0, text: '无效版本', revision: 3 },
    });
    assert.equal(response.frames.length, delivered);
  } finally {
    events.close();
  }
});

test('SSE accepts an exactly 8 MiB serialized frame and rejects one byte more', () => {
  const view = streamView();
  const message = streamMessage('');
  const empty = { ...view, savedMessages: [message] };
  const envelope = {
    chatId: view.task.chatId,
    taskId: view.task.taskId,
    requestId: view.task.requestId,
    task: taskDto(empty),
  };
  const overhead = Buffer.byteLength(
    `id: 1\nevent: task_snapshot\ndata: ${JSON.stringify(envelope)}\n\n`,
  );
  const content = 'x'.repeat(SSE_MAX_FRAME_BYTES - overhead);
  const events = new ChatEvents();
  try {
    const exact = new FakeResponse();
    events.subscribe(view.task.taskId, exact as unknown as ServerResponse, {
      task: () => ({ ...view, savedMessages: [{ ...message, content }] }),
    });
    assert.equal(exact.destroyed, false);
    assert.equal(Buffer.byteLength(exact.frames[0]!), SSE_MAX_FRAME_BYTES);
    const excess = new FakeResponse();
    events.subscribe(view.task.taskId, excess as unknown as ServerResponse, {
      task: () => ({ ...view, savedMessages: [{ ...message, content: content + 'x' }] }),
    });
    assert.equal(excess.destroyed, true);
    assert.equal(excess.frames.length, 0);
    exact.writableLength = SSE_MAX_BUFFER_BYTES;
    events.publish({ type: 'task_progress', taskId: view.task.taskId, phase: 'saving' });
    assert.equal(exact.destroyed, true);
  } finally {
    events.close();
  }
});

test('SSE frame bounds count UTF-8 bytes and one socket failure does not block fanout', () => {
  const view = streamView();
  const smallEvents = new ChatEvents(15_000, 8192, 4096);
  const multibyte = new FakeResponse();
  try {
    smallEvents.subscribe(view.task.taskId, multibyte as unknown as ServerResponse, {
      task: () => ({ ...view, savedMessages: [streamMessage('中'.repeat(1400))] }),
    });
    assert.equal(multibyte.destroyed, true);
  } finally {
    smallEvents.close();
  }

  class RejectingResponse extends FakeResponse {
    rejectWrites = false;
    override write(frame: string) {
      if (this.rejectWrites) {
        throw new Error('closed socket');
      }
      return super.write(frame);
    }
  }
  const events = new ChatEvents();
  const broken = new RejectingResponse();
  const healthy = new FakeResponse();
  try {
    events.subscribe(view.task.taskId, broken as unknown as ServerResponse, { task: () => view });
    events.subscribe(view.task.taskId, healthy as unknown as ServerResponse, { task: () => view });
    broken.rejectWrites = true;
    events.publish({ type: 'task_progress', taskId: view.task.taskId, phase: 'saving' });
    assert.equal(broken.destroyed, true);
    assert.equal(healthy.frames.length, 2);
    assert.match(healthy.frames[1]!, /task_progress/);
  } finally {
    events.close();
  }
});

test('snapshot capture bounds buffered events and rejects another task identity', () => {
  const events = new ChatEvents(15_000, 8192, 4096);
  const view = streamView();
  const response = new FakeResponse();
  try {
    events.subscribe(view.task.taskId, response as unknown as ServerResponse, {
      task() {
        for (let revision = 1; revision <= 5; revision += 1) {
          events.publish({
            type: 'reply_preview',
            taskId: view.task.taskId,
            taskRevision: 1,
            streamRevision: revision,
            preview: { draftId: 'draft-1', order: 0, revision, text: 'x'.repeat(2000) },
          });
        }
        return view;
      },
    });
    assert.equal(response.destroyed, true);
    assert.equal(response.frames.length, 0);
    const mismatched = new FakeResponse();
    assert.throws(
      () =>
        events.subscribe(view.task.taskId, mismatched as unknown as ServerResponse, {
          task: () => ({ ...view, task: { ...view.task, taskId: 'another-task' } }),
        }),
      /Snapshot belongs to another task/,
    );
    events.publish({ type: 'task_progress', taskId: view.task.taskId, phase: 'saving' });
    assert.equal(mismatched.frames.length, 0);
  } finally {
    events.close();
  }
});

test('real HTTP SSE transfers a preview snapshot larger than the former 256 KiB budget', async () => {
  const view = streamView();
  const previews = Array.from({ length: 4 }, (_, index) => ({
    draftId: 'draft-' + index,
    order: index,
    revision: index + 1,
    text: '中'.repeat(24000),
  }));
  const events = new ChatEvents();
  const server = createServer((_request, response) => {
    events.subscribe(view.task.taskId, response, {
      task: () => ({ ...view, streamRevision: 4, previews }),
    });
    events.publish({
      type: 'reply_preview',
      taskId: view.task.taskId,
      taskRevision: 1,
      streamRevision: 5,
      preview: { ...previews[0]!, text: '追加的中文 😀', revision: 5 },
    });
    const message = streamMessage();
    events.publish({
      type: 'message_saved',
      taskId: view.task.taskId,
      taskRevision: 2,
      streamRevision: 6,
      committedDraftId: previews[0]!.draftId,
      message,
    });
    events.publish({
      type: 'task_finished',
      taskId: view.task.taskId,
      view: {
        ...view,
        task: { ...view.task, revision: 3, status: 'completed' },
        streamRevision: 7,
        previews: [],
        savedMessages: [message],
      },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}/events`);
    assert.match(response.headers.get('content-type')!, /text\/event-stream/);
    const text = await response.text();
    const frames = text.trim().split('\n\n');
    assert.equal(frames.length, 4);
    assert.ok(Buffer.byteLength(frames[0]!) > 256 * 1024);
    const snapshot = framePayload(frames[0]!);
    assert.deepEqual((snapshot.task as { previews: unknown[] }).previews, previews);
    assert.match(frames[1]!, /追加的中文 😀/);
    assert.equal(framePayload(frames[2]!).committedDraftId, 'draft-0');
    assert.match(frames[3]!, /"status":"completed"/);
  } finally {
    events.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
});
