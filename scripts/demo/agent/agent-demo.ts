import { randomUUID } from 'node:crypto';
import { createAgent } from '../../../src/bootstrap/agent/create-agent.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import { createDemoTool } from '../../support/agent/agent-fakes.js';
import type { Model } from '../../../src/agent/contracts.js';

// The second response is built from real tool results, not a prewritten final answer.
const model: Model = async (context) => {
  const results = context.messages.filter((message) => message.role === 'tool');
  if (results.length === 0) {
    console.log('模型第 1 轮：请求两个只读工具调用。');
    return {
      kind: 'tools',
      calls: [
        { callId: 'call-agent', name: 'lookup_concept', arguments: { topic: 'agent' } },
        { callId: 'call-tool', name: 'lookup_concept', arguments: { topic: 'tool' } },
      ],
    };
  }
  console.log('模型第 2 轮：已收到 ' + results.length + ' 个工具结果。');
  return {
    kind: 'final',
    text: results.map((message) => JSON.stringify(message.observation.result)).join('\n'),
  };
};
const agent = createAgent({
  model,
  tools: createToolRegistry([createDemoTool()]),
  buildContext: (state, tools) => ({
    system: 'Explain the fixed demo results. No network or database is available.',
    messages: state.messages,
    tools,
  }),
  events(event) {
    if (event.type === 'tool_finished') {
      console.log(
        '工具完成：',
        event.observation.round,
        event.observation.callId,
        event.observation.toolName,
        event.observation.result.status,
      );
    } else {
      console.log('任务事件：', event.type);
    }
  },
});
const result = await agent.run({
  taskId: randomUUID(),
  scope: {
    userId: 'demo-user',
    sessionId: 'demo-session',
    requestId: randomUUID(),
    action: 'start',
  },
  text: '解释 Agent 和工具的关系。',
});
console.log('终止原因：', result.reason);
console.log('最终结果：\n' + result.text);
if (result.reason !== 'completed') {
  process.exitCode = 1;
}
