import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplyStreams } from '../../src/application/chat/streaming/reply-streams.js';
import type { ReplyStreamEvent } from '../../src/application/chat/streaming/contracts.js';

test('the first text is published immediately and pending text cannot alter its snapshot', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  const draftId = streams.update('task', { sourceId: 'reply', order: 1, text: '你' });
  assert.ok(draftId);
  assert.deepEqual(streams.snapshot('task'), {
    streamRevision: 1,
    previews: [{ draftId, order: 1, text: '你', revision: 1 }],
  });
  assert.equal(events.length, 1);

  streams.update('task', { sourceId: 'reply', order: 1, text: '你好' });
  t.mock.timers.tick(60);
  streams.update('task', { sourceId: 'reply', order: 1, text: '你好，世界😀' });
  assert.equal(streams.snapshot('task').previews[0]!.text, '你');
  assert.equal(streams.snapshot('task').streamRevision, 1);
  t.mock.timers.tick(39);
  assert.equal(events.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(streams.snapshot('task'), {
    streamRevision: 2,
    previews: [{ draftId, order: 1, text: '你好，世界😀', revision: 2 }],
  });
  assert.equal(events.length, 2);
});

test('multiple drafts keep independent identities and publish their latest texts in order', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  const question = streams.update('task', { sourceId: 'question', order: 2, text: '题' });
  const explanation = streams.update('task', { sourceId: 'explanation', order: 1, text: '解' });
  assert.notEqual(question, explanation);
  streams.update('task', { sourceId: 'question', order: 2, text: '题目' });
  streams.update('task', { sourceId: 'explanation', order: 1, text: '解释' });
  t.mock.timers.tick(100);
  assert.deepEqual(streams.snapshot('task'), {
    streamRevision: 4,
    previews: [
      { draftId: explanation, order: 1, text: '解释', revision: 3 },
      { draftId: question, order: 2, text: '题目', revision: 4 },
    ],
  });
  assert.equal(events.length, 4);
});

test('duplicate source ordering cannot produce a snapshot rejected by the client contract', () => {
  const streams = new ReplyStreams(() => {});
  try {
    streams.start('task');
    const draftId = streams.update('task', { sourceId: 'first', order: 1, text: '第一条' });
    assert.equal(streams.update('task', { sourceId: 'second', order: 1, text: '重复顺序' }), null);
    assert.equal(streams.update('task', { sourceId: 'second', order: 2, text: '迟到更正' }), null);
    assert.deepEqual(streams.snapshot('task'), {
      streamRevision: 1,
      previews: [{ draftId, order: 1, text: '第一条', revision: 1 }],
    });
  } finally {
    streams.close();
  }
});

test('commit removes buffered text and closes its source before an official saved event', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  const draftId = streams.update('task', { sourceId: 'feedback', order: 1, text: '反馈' });
  streams.update('task', { sourceId: 'feedback', order: 1, text: '完整反馈' });
  assert.deepEqual(streams.commit('task', 'feedback'), {
    streamRevision: 2,
    committedDraftId: draftId,
  });
  assert.deepEqual(streams.snapshot('task'), { streamRevision: 2, previews: [] });
  assert.equal(streams.update('task', { sourceId: 'feedback', order: 1, text: '迟到' }), null);
  assert.deepEqual(streams.commit('task', 'feedback'), {
    streamRevision: 2,
    committedDraftId: null,
  });
  t.mock.timers.tick(100);
  assert.equal(events.length, 1);
});

test('discard closes known and not-yet-published sources without reviving their previews', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  streams.discard('task', 'unknown', 'superseded');
  assert.equal(streams.update('task', { sourceId: 'unknown', order: 1, text: '迟到' }), null);
  const draftId = streams.update('task', { sourceId: 'rejected', order: 2, text: '内容' });
  streams.update('task', { sourceId: 'rejected', order: 2, text: '待发内容' });
  streams.discard('task', 'rejected', 'tool_rejected');
  streams.discard('task', 'rejected', 'tool_rejected');
  t.mock.timers.tick(100);
  assert.deepEqual(events[1], {
    type: 'reply_discarded',
    taskId: 'task',
    streamRevision: 2,
    draftId,
    reason: 'tool_rejected',
  });
  assert.equal(events.length, 2);
  assert.deepEqual(streams.snapshot('task'), { streamRevision: 2, previews: [] });
});

test('stopping freezes published text and terminal cleanup releases text and queued events', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  const draftId = streams.update('task', { sourceId: 'reply', order: 1, text: '已展示' });
  streams.update('task', { sourceId: 'reply', order: 1, text: '停止前待发' });
  streams.freeze('task');
  t.mock.timers.tick(100);
  assert.deepEqual(streams.snapshot('task'), {
    streamRevision: 1,
    previews: [{ draftId, order: 1, text: '已展示', revision: 1 }],
  });
  assert.equal(streams.update('task', { sourceId: 'reply', order: 1, text: '停止后迟到' }), null);
  assert.equal(streams.update('task', { sourceId: 'new', order: 2, text: '停止后新回复' }), null);
  streams.finish('task');
  t.mock.timers.tick(100);
  assert.deepEqual(streams.snapshot('task'), { streamRevision: 0, previews: [] });
  assert.equal(streams.update('task', { sourceId: 'reply', order: 1, text: '终态后' }), null);
  assert.equal(events.length, 1);
});

test('UTF-8 preview limits discard only the overflowing source and allow official commit', (t) => {
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event), {
    maxPreviewBytes: 4,
  });
  t.after(() => streams.close());
  streams.start('task');
  const draftId = streams.update('task', { sourceId: 'emoji', order: 1, text: '😀' });
  assert.ok(draftId);
  assert.equal(streams.update('task', { sourceId: 'emoji', order: 1, text: '😀!' }), null);
  assert.deepEqual(events[1], {
    type: 'reply_discarded',
    taskId: 'task',
    streamRevision: 2,
    draftId,
    reason: 'preview_unavailable',
  });
  assert.deepEqual(streams.commit('task', 'emoji'), {
    streamRevision: 2,
    committedDraftId: null,
  });
  assert.ok(streams.update('task', { sourceId: 'another', order: 2, text: '好' }));
});

test('task cache budget includes both published and pending UTF-8 text', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streams = new ReplyStreams(() => {}, { maxTaskBytes: 20 });
  t.after(() => streams.close());
  streams.start('task');
  streams.update('task', { sourceId: 'first', order: 1, text: '中文' });
  streams.update('task', { sourceId: 'first', order: 1, text: '中文字' });
  // Published 6 + buffered 9 + new 6 exceeds 20, although the latest texts alone fit.
  assert.equal(streams.update('task', { sourceId: 'second', order: 2, text: '中文' }), null);
  t.mock.timers.tick(100);
  assert.ok(streams.update('task', { sourceId: 'third', order: 3, text: '中文' }));
  assert.equal(streams.snapshot('task').previews.length, 2);
  assert.equal(streams.update('task', { sourceId: 'second', order: 2, text: '中' }), null);
});

test('duplicate text and reverting a pending update do not publish phantom revisions', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  t.after(() => streams.close());
  streams.start('task');
  assert.equal(streams.update('task', { sourceId: 'reply', order: 1, text: '' }), null);
  const draftId = streams.update('task', { sourceId: 'reply', order: 1, text: '相同' });
  assert.equal(streams.update('task', { sourceId: 'reply', order: 1, text: '相同' }), draftId);
  streams.update('task', { sourceId: 'reply', order: 1, text: '临时变化' });
  streams.update('task', { sourceId: 'reply', order: 1, text: '相同' });
  t.mock.timers.tick(100);
  assert.equal(events.length, 1);
  assert.equal(streams.snapshot('task').streamRevision, 1);
});

test('observer failure and mutation cannot damage cached text or trigger replay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let notifications = 0;
  const streams = new ReplyStreams((event) => {
    notifications += 1;
    if (event.type === 'reply_preview') {
      Object.assign(event.preview, { text: '观察者改写' });
    }
    throw new Error('Disconnected observer');
  });
  t.after(() => streams.close());
  streams.start('task');
  streams.update('task', { sourceId: 'reply', order: 1, text: '原文' });
  const detached = streams.snapshot('task');
  Object.assign(detached.previews[0]!, { text: '快照改写' });
  assert.equal(streams.snapshot('task').previews[0]!.text, '原文');
  streams.update('task', { sourceId: 'reply', order: 1, text: '完整原文' });
  t.mock.timers.tick(100);
  assert.equal(streams.snapshot('task').previews[0]!.text, '完整原文');
  assert.equal(notifications, 2);
});

test('task identities stay isolated and close cancels all outstanding previews', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ReplyStreamEvent[] = [];
  const streams = new ReplyStreams((event) => events.push(event));
  streams.start('first');
  streams.start('second');
  streams.update('first', { sourceId: 'reply', order: 1, text: '第一条' });
  streams.update('second', { sourceId: 'reply', order: 1, text: '第二条' });
  streams.update('second', { sourceId: 'reply', order: 1, text: '第二条待发' });
  streams.finish('first');
  assert.equal(streams.snapshot('second').streamRevision, 1);
  streams.close();
  t.mock.timers.tick(100);
  streams.start('third');
  assert.deepEqual(streams.snapshot('second'), { streamRevision: 0, previews: [] });
  assert.equal(streams.update('third', { sourceId: 'reply', order: 1, text: '关闭后' }), null);
  assert.equal(events.length, 2);
});
