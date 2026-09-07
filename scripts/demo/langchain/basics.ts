import { createAgent, tool } from 'langchain';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { ScriptedChatModel } from '../../../tests/support/langchain/scripted-model.js';
import { createLangChainChatModel } from '../../../src/infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';

const real = process.argv.includes('--real');
if (process.argv.slice(2).some((argument) => argument !== '--real')) {
  throw new Error('Usage: npm run langchain:basics -- [--real]');
}

const lookupConcept = tool(({ topic }) => `${topic}：模型提出工具调用，程序执行后回填结果。`, {
  name: 'lookup_concept',
  description: '读取固定的 Agent 概念说明，不访问网络、不写数据库。',
  schema: z.object({ topic: z.string().min(1) }),
});

function exampleAgent() {
  if (real) {
    return createAgent({
      model: createLangChainChatModel(loadModelConfig()),
      tools: [lookupConcept],
    });
  }
  const model = new ScriptedChatModel([
    new AIMessage({
      content: '',
      tool_calls: [{ id: 'lookup-1', name: 'lookup_concept', args: { topic: 'Agent' } }],
    }),
    new AIMessage('Agent 的循环是：模型提出调用 → 程序执行工具 → 模型读取结果并回答。'),
  ]);
  return createAgent({ model, tools: [lookupConcept] });
}

console.log(
  real
    ? '真实模型：显式访问配置的供应商，只使用固定只读工具。'
    : '离线脚本模型：展示 API 和执行机制，不验证模型推理能力。',
);
const result = await exampleAgent().invoke(
  {
    messages: [
      { role: 'user', content: '请先调用 lookup_concept 查询 Agent，然后依据工具结果简短解释。' },
    ],
  },
  { signal: AbortSignal.timeout(90000), recursionLimit: 10 },
);
if (real && !result.messages.some(ToolMessage.isInstance)) {
  throw new Error('模型未调用工具，本次不计作工具循环验证通过。');
}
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
  { streamMode: 'updates', signal: AbortSignal.timeout(90000), recursionLimit: 10 },
);
for await (const update of stream) {
  console.log(Object.keys(update));
}
