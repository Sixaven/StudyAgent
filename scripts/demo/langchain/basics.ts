import { createAgent, tool } from 'langchain';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { ScriptedChatModel } from '../../../tests/support/langchain/scripted-model.js';

const lookupConcept = tool(({ topic }) => `${topic}：模型提出工具调用，程序执行后回填结果。`, {
  name: 'lookup_concept',
  description: '读取固定的 Agent 概念说明，不访问网络、不写数据库。',
  schema: z.object({ topic: z.string().min(1) }),
});

function exampleAgent() {
  const model = new ScriptedChatModel([
    new AIMessage({
      content: '',
      tool_calls: [{ id: 'lookup-1', name: 'lookup_concept', args: { topic: 'Agent' } }],
    }),
    new AIMessage('Agent 的循环是：模型提出调用 → 程序执行工具 → 模型读取结果并回答。'),
  ]);
  return createAgent({ model, tools: [lookupConcept] });
}

console.log('离线脚本模型：展示 API 和执行机制，不验证模型推理能力。');
const result = await exampleAgent().invoke({
  messages: [{ role: 'user', content: '什么是 Agent？' }],
});
for (const message of result.messages) {
  console.log({
    role: message.type,
    calls: AIMessage.isInstance(message) ? message.tool_calls : undefined,
    callId: ToolMessage.isInstance(message) ? message.tool_call_id : undefined,
    content: message.content,
  });
}

console.log('\nstreamMode=updates：观察节点更新，不是 token 流。');
const stream = await exampleAgent().stream(
  { messages: [{ role: 'user', content: '什么是 Agent？' }] },
  { streamMode: 'updates' },
);
for await (const update of stream) {
  console.log(Object.keys(update));
}
