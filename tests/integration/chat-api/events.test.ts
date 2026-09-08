import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { chatFixture } from '../../support/chat-api.js';
import { ChatEvents } from '../../../src/infrastructure/http/chat/events.js';
import { ChatQueries } from '../../../src/application/chat/services/queries.js';
import { createChatReadUnit } from '../../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';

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
    response.writableLength = 256 * 1024;
    events.publish({ type: 'task_progress', taskId: final.task.taskId, phase: 'saving' });
    assert.equal(response.destroyed, true);
  } finally {
    events.close();
    await system.close();
    await f.close();
  }
});
