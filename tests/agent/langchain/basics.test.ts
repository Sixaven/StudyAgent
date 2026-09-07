import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgent, createMiddleware, tool } from 'langchain';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { ScriptedChatModel } from '../../support/langchain/scripted-model.js';
import { createOrderedToolsProbe } from '../../support/langchain/ordered-tools.js';

const input = { messages: [{ role: 'user' as const, content: 'Read concepts' }] };
function calls(...ids: string[]) {
  return new AIMessage({
    content: '',
    tool_calls: ids.map((id) => ({ id, name: 'lookup', args: { topic: id } })),
  });
}
function lookup(read: (topic: string) => string | Promise<string>) {
  return tool(({ topic }) => read(topic), {
    name: 'lookup',
    description: 'Read a fixed concept',
    schema: z.object({ topic: z.string() }),
  });
}

test('createAgent feeds matching tool results into the next model call and streams updates', async () => {
  const model = new ScriptedChatModel([calls('a', 'b'), new AIMessage('done')]);
  const agent = createAgent({ model, tools: [lookup((topic) => 'concept:' + topic)] });
  const updates = [];
  for await (const update of await agent.stream(input, { streamMode: 'updates' })) {
    updates.push(update);
  }
  assert.equal(model.inputs.length, 2);
  assert.ok(model.boundTools.length > 0);
  const messages = model.inputs[1]!;
  assert.deepEqual(
    messages.map((message) => message.type),
    ['human', 'ai', 'tool', 'tool'],
  );
  assert.deepEqual(
    messages
      .filter(ToolMessage.isInstance)
      .map((message) => [message.tool_call_id, message.content]),
    [
      ['a', 'concept:a'],
      ['b', 'concept:b'],
    ],
  );
  assert.ok(updates.length >= 3);
});

test('default scheduling is concurrent, ordered middleware follows model order even with delayed arrival', async () => {
  for (const ordered of [false, true]) {
    const order: string[] = [];
    const read = lookup(async (topic) => {
      order.push('start:' + topic);
      if (topic === 'a') {
        await delay(20);
      }
      order.push('end:' + topic);
      return topic;
    });
    // 外层钩子故意让 b 先抵达排序钩子，证明不是依赖调度巧合的普通互斥锁。
    const delayedArrival = createMiddleware({
      name: 'delayed-arrival',
      async wrapToolCall(request, handler) {
        if (request.toolCall.id === 'a') {
          await delay(10);
        }
        return handler(request);
      },
    });
    const model = new ScriptedChatModel([calls('a', 'b'), new AIMessage('done')]);
    const agent = createAgent({
      model,
      tools: [read],
      middleware: ordered ? [delayedArrival, createOrderedToolsProbe()] : [],
    });
    await agent.invoke(input);
    assert.deepEqual(
      order,
      ordered ? ['start:a', 'end:a', 'start:b', 'end:b'] : ['start:a', 'start:b', 'end:b', 'end:a'],
    );
  }
});

test('ordinary tool failure returns an error message without automatic tool retry', async () => {
  let attempts = 0;
  const model = new ScriptedChatModel([calls('a'), new AIMessage('cannot read')]);
  const agent = createAgent({
    model,
    tools: [
      lookup(() => {
        attempts += 1;
        throw new Error('read unavailable');
      }),
    ],
  });
  const result = await agent.invoke(input);
  const observation = result.messages.find(ToolMessage.isInstance);
  // 当前版本默认异常回填没有 status=error，生产桥接必须显式规范化。
  assert.ok(observation);
  assert.equal(observation.status, undefined);
  assert.match(String(observation?.content), /read unavailable/);
  assert.equal(attempts, 1);
  assert.equal(model.inputs.length, 2);
});

test('maxRetries zero disables caller retries and createAgent does not repeat a failed model call', async () => {
  const model = new ScriptedChatModel([
    async () => {
      throw new Error('model unavailable');
    },
  ]);
  await assert.rejects(createAgent({ model, tools: [] }).invoke(input), /model unavailable/);
  assert.equal(model.attempts, 1);
});

test('AbortSignal reaches the active model and prevents subsequent tools', async () => {
  const controller = new AbortController();
  let toolCalls = 0;
  let observedSignal: AbortSignal | undefined;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const model = new ScriptedChatModel([
    async (signal) => {
      observedSignal = signal;
      entered();
      await delay(10000, undefined, signal ? { signal } : {});
      return calls('a');
    },
  ]);
  const agent = createAgent({
    model,
    tools: [
      lookup(() => {
        toolCalls += 1;
        return 'unexpected';
      }),
    ],
  });
  const result = agent.invoke(input, { signal: controller.signal });
  const rejected = assert.rejects(result, /abort/i);
  await ready;
  controller.abort();
  await rejected;
  assert.equal(observedSignal?.aborted, true);
  assert.equal(toolCalls, 0);
  assert.equal(model.attempts, 1);
});
