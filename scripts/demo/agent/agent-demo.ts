import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { randomUUID } from 'node:crypto';
import { createAgent } from '../../../src/bootstrap/agent/create-agent.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import {
  createDemoTool,
  createScenarioModel,
  type DemoScenario,
} from '../../support/agent/agent-fakes.js';

const scenarioIndex = process.argv.indexOf('--scenario');
const scenario = scenarioIndex < 0 ? 'success' : process.argv[scenarioIndex + 1];
const scenarios: readonly string[] = ['success', 'fallback', 'repeat', 'cancel', 'budget'];
if (!scenario || !scenarios.includes(scenario)) {
  throw new Error('Expected --scenario success|fallback|repeat|cancel|budget');
}
const modelConfig = loadModelConfig();
const budgetIndex = process.argv.indexOf('--budget');
const budget = budgetIndex < 0 ? modelConfig.contextTokens : Number(process.argv[budgetIndex + 1]);
const controller = new AbortController();

const agent = createAgent({
  model: process.argv.includes('--real')
    ? createChatModel(modelConfig)
    : createScenarioModel(scenario as DemoScenario),
  limits: { modelTimeoutMs: modelConfig.modelTimeoutMs },
  tools: createToolRegistry([createDemoTool()]),
  context: { ...configuredContext(modelConfig), totalTokens: budget },
  events(event) {
    if (event.type === 'context_built') {
      console.log(
        '上下文预算：',
        event.budget.estimatedInput,
        '/',
        event.budget.inputLimit,
        '保留：',
        event.budget.retained,
        '移除：',
        event.budget.removed,
      );
    } else if (event.type === 'tool_finished') {
      console.log(
        '工具完成：',
        event.observation.round,
        event.observation.callId,
        event.observation.toolName,
        event.observation.result.status,
      );
    } else if (event.type === 'model_delta') {
      console.log('模型预览：', event.text);
      if (scenario === 'cancel') {
        controller.abort();
      }
    } else {
      console.log('任务事件：', event.type);
    }
  },
});
const result = await agent.run(
  {
    taskId: randomUUID(),
    scope: {
      userId: 'demo-user',
      sessionId: 'demo-session',
      requestId: randomUUID(),
      action: 'start',
    },
    text: '解释 Agent 和工具的关系。',
    fragments:
      scenario === 'budget'
        ? [{ id: 'old-history', source: 'history', data: '旧学习历史'.repeat(5000) }]
        : [],
  },
  controller.signal,
);
console.log('终止原因：', result.reason);
console.log('最终结果：', result.text);
let expected = 'completed';
if (scenario === 'repeat') {
  expected = 'repeated_call';
} else if (scenario === 'cancel') {
  expected = 'cancelled';
}
if (result.reason !== expected) {
  process.exitCode = 1;
}
