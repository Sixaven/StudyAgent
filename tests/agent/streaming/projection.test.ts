import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelAction } from '../../../src/agent/contracts.js';
import type { ReplyObserver, ReplySource } from '../../../src/agent/streaming/contracts.js';
import {
  createFollowUpProjection,
  createReplyProjector,
} from '../../../src/agent/streaming/reply-projector.js';
import { createToolTextReader } from '../../../src/agent/streaming/tool-text-reader.js';

function observations() {
  const previews: { source: ReplySource; text: string }[] = [];
  const bound: ReplySource[] = [];
  const discarded: { source: ReplySource; reason: string }[] = [];
  const observer: ReplyObserver = {
    preview(source, text) {
      previews.push({ source, text });
    },
    bound(source) {
      bound.push(source);
    },
    discard(source, reason) {
      discarded.push({ source, reason });
    },
  };
  return { observer, previews, bound, discarded };
}

function action(calls: { callId: string; name: string; arguments: unknown }[]): ModelAction {
  return { kind: 'tools', calls };
}

test('reader finds only the root field at every split, including escaped Unicode pairs', () => {
  const body =
    '{"nested":{"content":"ignore","items":[true,false,null,-1.25e+3]},' +
    '"note":"content is not a key here",' +
    '"con\\u0074ent":"中文\\n\\\"\\\\\\t\\b\\f\\r\\/\\uD83D\\uDE80🚀"}';
  const expected = '中文\n"\\\t\b\f\r/🚀🚀';
  for (let split = 0; split <= body.length; split += 1) {
    const reader = createToolTextReader('content');
    reader.append(body.slice(0, split));
    reader.append(body.slice(split));
    assert.deepEqual(reader.finish(), {
      text: expected,
      targetComplete: true,
      complete: true,
      invalid: false,
    });
  }
  const reader = createToolTextReader('content');
  for (const character of body.split('')) {
    reader.append(character);
  }
  assert.equal(reader.finish().text, expected);
});

test('reader waits for a full surrogate pair instead of publishing half an emoji', () => {
  const reader = createToolTextReader('content');
  assert.equal(reader.append('{"content":"A\\uD83D').text, 'A');
  assert.equal(reader.append('\\uDE').text, 'A');
  assert.equal(reader.append('80').text, 'A🚀');
  assert.equal(reader.append('"}').invalid, false);
  assert.equal(reader.finish().invalid, false);
});

test('reader rejects duplicate root targets, wrong types, bad grammar and truncated input', () => {
  const invalid = [
    '{"content":"a","content":"b"}',
    '{"content":3}',
    '{"content":null}',
    '{"content":["a"]}',
    '{"content":{"content":"a"}}',
    '{"content":"a",}',
    '{"x":[1,],"content":"a"}',
    '{"x":01,"content":"a"}',
    '{"x":1.,"content":"a"}',
    '{"x":1e+,"content":"a"}',
    '{"x":tru,"content":"a"}',
    '{"content" "a"}',
    '{"content":"a\\q"}',
    '{"content":"a\n"}',
    '{"content":"\\uD83D"}',
    '{"content":"\\uDE80"}',
    '{"content":"\\uD83Dx"}',
    '{"content":"a"}{}',
    '[{"content":"a"}]',
    '{"nested":{"content":"a"}}',
    '{"content":"a',
    '{"content":"a"',
    '{"content":"\\u12',
  ];
  for (const body of invalid) {
    const reader = createToolTextReader('content');
    for (const character of body.split('')) {
      reader.append(character);
    }
    assert.equal(reader.finish().invalid, true, body);
  }
});

test('reader accepts nested JSON values and reordered target fields', () => {
  const values = [
    '{"content":"a","rest":[]}',
    '{"rest":[{},[],0,-0,1.2,1E-4,null,true,false],"content":"a"}',
    '{"rest":{"content":"nested","deep":[{"feedback":"nested"}]},"content":"a"}',
    ' \n { "content" : "a" } \t ',
  ];
  for (const body of values) {
    const reader = createToolTextReader('content');
    for (const character of body.split('')) {
      reader.append(character);
    }
    const result = reader.finish();
    assert.equal(result.invalid, false, body);
    assert.equal(result.text, 'a');
  }
});

test('reader bounds parameters and decoded body in UTF-8 bytes, including split raw pairs', () => {
  const body = '{"content":"🚀"}';
  const reader = createToolTextReader('content', {
    maxParameterBytes: Buffer.byteLength(body),
    maxTextBytes: 4,
  });
  for (const character of body.split('')) {
    reader.append(character);
  }
  assert.equal(reader.finish().invalid, false);

  const textLimited = createToolTextReader('content', { maxTextBytes: 3 });
  assert.equal(textLimited.append(body).invalid, true);
  const parameterLimited = createToolTextReader('content', {
    maxParameterBytes: Buffer.byteLength(body) - 1,
  });
  assert.equal(parameterLimited.append(body).invalid, true);
});

test('projector separates interleaved calls and binds final call identities', () => {
  const recorded = observations();
  const projector = createReplyProjector({
    externalTaskId: 'external',
    runtimeTaskId: 'runtime',
    round: 2,
    allowedTools: ['save_step'],
    observer: recorded.observer,
  });
  projector.delta({ index: 0, argumentsDelta: '{"content":"讲解' });
  projector.delta({ index: 1, nameDelta: 'save_', argumentsDelta: '{"content":"题目' });
  assert.equal(recorded.previews.length, 0);
  projector.delta({ index: 0, nameDelta: 'save_step', id: 'explanation' });
  projector.delta({ index: 1, nameDelta: 'step', id: 'question' });
  projector.delta({ index: 1, argumentsDelta: '？","kind":"question"}' });
  projector.delta({ index: 0, argumentsDelta: '。","kind":"explanation"}' });
  assert.equal(recorded.bound.length, 0);
  projector.complete(
    action([
      {
        callId: 'explanation',
        name: 'save_step',
        arguments: { content: '讲解。', kind: 'explanation' },
      },
      { callId: 'question', name: 'save_step', arguments: { content: '题目？', kind: 'question' } },
    ]),
  );
  assert.deepEqual(
    recorded.bound.map((source) => source.callId),
    ['explanation', 'question'],
  );
  assert.equal(recorded.bound[0]!.order < recorded.bound[1]!.order, true);
  assert.equal(
    recorded.previews.every((preview) => preview.source.callId === null),
    true,
  );
  assert.notEqual(recorded.bound[0]!.sourceId, recorded.bound[1]!.sourceId);
  assert.deepEqual(JSON.parse(recorded.bound[0]!.sourceId), [
    'external',
    'runtime',
    2,
    0,
    'content',
  ]);
  const beforeLate = recorded.previews.length;
  projector.delta({ index: 0, argumentsDelta: 'late' });
  assert.equal(recorded.previews.length, beforeLate);
  projector.toolResult('explanation', true);
  projector.close('tool_rejected');
  assert.deepEqual(
    recorded.discarded.map((item) => item.source.callId),
    ['question'],
  );
});

test('projector ignores unapproved tools and fails closed on malformed/mismatched fields', () => {
  const recorded = observations();
  const projector = createReplyProjector({
    runtimeTaskId: 'runtime',
    round: 1,
    allowedTools: ['save_step'],
    observer: recorded.observer,
  });
  projector.delta({ index: 0, nameDelta: 'submit_evaluation', argumentsDelta: '{"feedback":"x"}' });
  projector.delta({ index: 1, nameDelta: 'search_evidence', argumentsDelta: '{"content":"x"}' });
  projector.complete(
    action([
      { callId: 'evaluation', name: 'submit_evaluation', arguments: { feedback: 'x' } },
      { callId: 'search', name: 'search_evidence', arguments: { content: 'x' } },
    ]),
  );
  assert.equal(recorded.previews.length, 0);
  assert.equal(recorded.bound.length, 0);

  for (const variant of [
    'duplicate',
    'wrong_type',
    'changed_text',
    'changed_id',
    'final',
  ] as const) {
    const local = observations();
    const source = createReplyProjector({
      runtimeTaskId: variant,
      round: 1,
      allowedTools: ['save_step'],
      observer: local.observer,
    });
    let argumentsDelta = '{"content":"a"}';
    if (variant === 'duplicate') {
      argumentsDelta = '{"content":"a","content":"b"}';
    } else if (variant === 'wrong_type') {
      argumentsDelta = '{"content":1}';
    }
    source.delta({ index: 0, id: 'call', nameDelta: 'save_step', argumentsDelta });
    let complete: ModelAction = action([
      {
        callId: variant === 'changed_id' ? 'other' : 'call',
        name: 'save_step',
        arguments: { content: variant === 'changed_text' ? 'other' : 'a' },
      },
    ]);
    if (variant === 'final') {
      complete = { kind: 'final', text: 'execution summary' };
    }
    source.complete(complete);
    assert.equal(local.bound.length, 0, variant);
    assert.equal(local.discarded.length, 1, variant);
    source.delta({ index: 0, nameDelta: 'save_step', argumentsDelta: '{"content":"reopen"}' });
    assert.equal(local.discarded.length, 1);
  }
});

test('tool identity changes, rejection and early close discard only their own source', () => {
  const recorded = observations();
  const projector = createReplyProjector({
    runtimeTaskId: 'runtime',
    round: 1,
    allowedTools: ['save_step', 'submit_evaluation'],
    observer: recorded.observer,
  });
  projector.delta({ index: 0, nameDelta: 'save_step', id: 'a', argumentsDelta: '{"content":"a"}' });
  projector.delta({ index: 1, nameDelta: 'submit_evaluation', argumentsDelta: '{"feedback":"b"}' });
  projector.delta({ index: 0, id: 'changed' });
  projector.complete(
    action([
      { callId: 'a', name: 'save_step', arguments: { content: 'a' } },
      { callId: 'b', name: 'submit_evaluation', arguments: { feedback: 'b' } },
    ]),
  );
  projector.toolResult('b', false);
  projector.close();
  assert.deepEqual(
    recorded.discarded.map((item) => item.reason),
    ['invalid_generation', 'tool_rejected'],
  );
  assert.deepEqual(
    recorded.bound.map((item) => item.field),
    ['feedback'],
  );
});

test('projector byte limits discard previews without changing the complete action', () => {
  const recorded = observations();
  const projector = createReplyProjector({
    runtimeTaskId: 'runtime',
    round: 1,
    allowedTools: ['save_step'],
    observer: recorded.observer,
    maxTextBytes: 3,
  });
  projector.delta({ index: 0, nameDelta: 'save_step', argumentsDelta: '{"content":"A' });
  projector.delta({ index: 0, argumentsDelta: '中文"}' });
  const complete = action([{ callId: 'call', name: 'save_step', arguments: { content: 'A中文' } }]);
  projector.complete(complete);
  assert.equal(recorded.previews.at(-1)!.text, 'A');
  assert.equal(recorded.discarded.at(-1)!.reason, 'preview_unavailable');
  assert.equal(complete.kind, 'tools');
  assert.equal(recorded.bound.length, 0);
});

test('projector observer failures do not change parsing, binding or tool execution', () => {
  let bound = 0;
  const projector = createReplyProjector({
    runtimeTaskId: 'runtime',
    round: 1,
    allowedTools: ['save_step'],
    observer: {
      preview() {
        throw new Error('observer failed');
      },
      bound() {
        bound += 1;
        throw new Error('observer failed');
      },
      discard() {
        throw new Error('observer failed');
      },
    },
  });
  projector.delta({ index: 0, nameDelta: 'save_step', argumentsDelta: '{"content":"valid"}' });
  projector.complete(
    action([{ callId: 'call', name: 'save_step', arguments: { content: 'valid' } }]),
  );
  projector.toolResult('call', false);
  projector.close();
  assert.equal(bound, 1);
});

test('ordinary follow-up prose streams complete characters and binds only equal final text', () => {
  const recorded = observations();
  const projection = createFollowUpProjection({
    externalTaskId: 'task',
    runtimeTaskId: 'follow-up',
    observer: recorded.observer,
  });
  projection.delta('中文\ud83d');
  assert.equal(recorded.previews.at(-1)!.text, '中文');
  projection.delta('\ude80\n```ts\n');
  assert.equal(recorded.previews.at(-1)!.text, '中文🚀\n```ts\n');
  assert.equal(projection.complete('中文🚀\n```ts\n'), true);
  assert.equal(recorded.bound[0]!.sourceId, projection.source.sourceId);
  projection.delta('late');
  assert.equal(recorded.previews.length, 2);

  const mismatch = createFollowUpProjection({
    runtimeTaskId: 'other',
    observer: recorded.observer,
  });
  mismatch.delta('partial');
  assert.equal(mismatch.complete('different'), false);
  assert.equal(recorded.discarded.at(-1)!.reason, 'invalid_generation');
});

test('follow-up limit/invalid pair closes only the preview and ignores later content', () => {
  for (const fragment of ['中文', '\ud83dx', '\ude80']) {
    const recorded = observations();
    const projection = createFollowUpProjection({
      runtimeTaskId: 'follow-up',
      observer: recorded.observer,
      maxTextBytes: 4,
    });
    projection.delta(fragment);
    assert.equal(recorded.discarded.length, 1);
    projection.delta('later');
    projection.close();
    assert.equal(recorded.discarded.length, 1);
    assert.equal(projection.complete(fragment), false);
  }
});
