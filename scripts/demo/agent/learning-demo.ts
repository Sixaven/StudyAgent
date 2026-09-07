import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { LearningScriptModel } from '../../../fixtures/agent/langchain/script.js';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createLearningAgent } from '../../../src/bootstrap/agent/learning-agent.js';
import type { LearningAction, LearningResult } from '../../../src/agent/learning/learning-task.js';
import { createLearningFake } from '../../support/agent/learning-fake.js';
import { createLearningScript } from '../../../fixtures/agent/scenarios.js';

const real = process.argv.includes('--real');
const automated = process.argv.includes('--auto');
const configIndex = process.argv.indexOf('--config');
const configPath = configIndex < 0 ? 'config/agent-model.json' : process.argv[configIndex + 1];
if (!configPath) {
  throw new Error('--config requires a path');
}
const runtimeIndex = process.argv.indexOf('--runtime');
const runtimePath = runtimeIndex < 0 ? 'config/agent-runtime.json' : process.argv[runtimeIndex + 1];
if (!runtimePath) {
  throw new Error('--runtime requires a path');
}
const selected = createConfiguredEngine({
  configPath,
  runtimePath,
  mode: real ? 'real' : 'script',
  scripts: {
    manual: createLearningScript,
    langchain: () => new LearningScriptModel(createLearningScript()),
  },
});
console.log('engine/model:', selected.label);
let snapshot: LearningResult['snapshot'];
const business = createLearningFake();
const agent = createLearningAgent(business, {
  configPath,
  onSnapshot(value) {
    snapshot = value;
  },
  engine: selected.engine,
  events(event) {
    if (event.type === 'model_delta') {
      process.stdout.write(event.text);
    } else if (event.type === 'tool_finished') {
      console.log('\n工具：', event.observation.toolName, event.observation.result.status);
    } else if (event.type === 'step_saved') {
      console.log('\n已保存步骤：', event.stepId);
    }
  },
});
console.log(
  real ? '真实模型 + 内存业务。退出后数据丢失。' : '脚本模型 + 内存业务，评价为预设演示结果。',
);
console.log('来源为本地固定教学样例，不是实时 RAG；长期掌握度结算为预设结果。');
function print(result: LearningResult): void {
  console.log('\n结果：', result.status, result.task?.reason ?? '', result.message ?? '');
  if (result.task?.text) {
    console.log(result.task.text);
  }
  if (result.snapshot) {
    snapshot = result.snapshot;
    const step = snapshot.currentStep;
    console.log('会话：', snapshot.session.id, snapshot.session.status);
    if (step) {
      console.log(step.kind + ':', step.content);
      for (const reference of step.references) {
        console.log('来源：', reference.title, reference.originalUrl);
      }
      if ((step.kind === 'question' || step.kind === 'practice') && step.submission) {
        console.log('评价：', step.submission.evaluation.feedback);
      }
    }
  }
}
async function execute(action: LearningAction): Promise<void> {
  try {
    const result = await agent.run(action);
    print(result);
    if (action.action === 'submit_answer' && result.snapshot) {
      const submitted = business.context.getSubmission(
        action.userId,
        action.sessionId,
        action.stepId,
      );
      if (submitted) {
        console.log('已保存评价：', submitted.evaluation.result, submitted.evaluation.feedback);
      }
    }
    if (automated && result.status === 'task' && result.task?.reason !== 'completed') {
      process.exitCode = 1;
    }
  } catch (error) {
    // Do not expose raw network objects, credentials, or provider error bodies.
    console.error('执行失败：', error instanceof Error ? error.name : 'UnknownError');
    process.exitCode = 1;
  }
}
function base() {
  return { userId: 'demo-user', requestId: randomUUID() };
}
if (automated) {
  await execute({
    ...base(),
    action: 'start',
    topic: 'Agent',
    availableMinutes: 20,
    goal: '理解工具循环',
  });
  const current = snapshot?.currentStep;
  if (current?.status === 'awaiting_answer' && snapshot) {
    await execute({
      ...base(),
      action: 'submit_answer',
      sessionId: snapshot.session.id,
      stepId: current.id,
      answer: 'Runtime 执行经过校验的工具，并将结果交回模型。',
    });
  } else {
    process.exitCode = 1;
  }
} else {
  console.log('命令：start Agent 20 | answer 原始答案 | continue | resume | interrupt | quit');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let pending = 0;
  terminal.on('line', (line) => {
    const separator = line.indexOf(' ');
    const command = separator < 0 ? line : line.slice(0, separator);
    const payload = separator < 0 ? '' : line.slice(separator + 1);
    if (command === 'quit') {
      if (pending > 0) {
        console.log('请先 interrupt，等待任务结束再退出。');
      } else {
        terminal.close();
      }
      return;
    }
    let input: LearningAction;
    if (command === 'start') {
      const match = /^(.*)\s+(\d+)$/.exec(payload);
      input = {
        ...base(),
        action: 'start',
        topic: match?.[1] ?? payload,
        availableMinutes: Number(match?.[2] ?? 20),
        goal: '理解主题并完成检查题',
      };
    } else if (snapshot && command === 'answer') {
      if (!snapshot.currentStep) {
        console.log('没有可回答步骤。');
        return;
      }
      input = {
        ...base(),
        action: 'submit_answer',
        sessionId: snapshot.session.id,
        stepId: snapshot.currentStep.id,
        answer: payload,
      };
    } else if (snapshot && ['continue', 'resume', 'interrupt'].includes(command)) {
      input = {
        ...base(),
        action: command as 'continue' | 'resume' | 'interrupt',
        sessionId: snapshot.session.id,
      };
    } else {
      console.log('请先 start，或输入有效命令。');
      return;
    }
    pending += 1;
    const result = execute(input);
    void result.finally(() => {
      pending -= 1;
    });
  });
}
