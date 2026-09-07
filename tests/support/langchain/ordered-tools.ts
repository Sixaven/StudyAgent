import { createMiddleware } from 'langchain';
import { AIMessage } from '@langchain/core/messages';

// M1 扩展点实验：每次任务新建实例；M2 再接入业务刷新、错误映射与限额。
export function createOrderedToolsProbe() {
  const gates = new Map<string, { previous: Promise<void>; release: () => void }>();
  return createMiddleware({
    name: 'ordered-tools-probe',
    afterModel(state) {
      gates.clear();
      const message = state.messages.at(-1);
      if (!AIMessage.isInstance(message)) {
        throw new Error('Expected an AI message');
      }
      let previous = Promise.resolve();
      for (const call of message.tool_calls ?? []) {
        if (!call.id || gates.has(call.id)) {
          throw new Error('Tool call IDs must be present and unique');
        }
        let release!: () => void;
        const completion = new Promise<void>((resolve) => {
          release = resolve;
        });
        gates.set(call.id, { previous, release });
        previous = completion;
      }
    },
    async wrapToolCall(request, handler) {
      const gate = gates.get(request.toolCall.id ?? '');
      if (!gate) {
        throw new Error('Tool call was not scheduled');
      }
      // 顺序来自模型数组预建的依赖链，而不是钩子抢锁的先后。
      await gate.previous;
      try {
        request.runtime.signal?.throwIfAborted();
        return await handler(request);
      } finally {
        gate.release();
      }
    },
  });
}
