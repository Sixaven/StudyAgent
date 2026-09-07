import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { LearningScriptModel } from '../../../fixtures/agent/langchain/script.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { createAgentBusiness } from '../../../src/bootstrap/agent/business-adapter.js';
import { createLearningAgent } from '../../../src/bootstrap/agent/learning-agent.js';
import type { LearningAction } from '../../../src/agent/learning/learning-task.js';
import { createLearningScript } from '../../../fixtures/agent/scenarios.js';
import {
  persistentSource,
  persistentUser,
  publishAgentFixture,
} from '../../support/agent/persistent-fixture.js';

const argumentsList = process.argv.slice(2);
function option(name: string, fallback: string): string {
  const index = argumentsList.indexOf(name);
  if (index < 0) {
    return fallback;
  }
  const value = argumentsList[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(name + ' requires a value');
  }
  argumentsList.splice(index, 2);
  return value;
}
const directory = resolve(option('--dir', 'var/agent-m4-demo'));
const configPath = option('--config', 'config/agent-model.json');
const runtimePath = option('--runtime', 'config/agent-runtime.json');
const realIndex = argumentsList.indexOf('--real');
const real = realIndex >= 0;
if (real) {
  argumentsList.splice(realIndex, 1);
}
const command = argumentsList[0] ?? 'auto';
const config = loadConfig({
  STUDY_DATABASE_PATH: resolve(directory, 'learning.sqlite'),
  STUDY_RAW_FILES_PATH: resolve(directory, 'raw'),
});
const system = openBusinessSystem({
  config,
  sources: [persistentSource],
  events: {
    emit(event) {
      console.error('retrieval:', JSON.stringify(event));
    },
  },
});
const cancellation = new AbortController();
const stop = () => cancellation.abort();
process.once('SIGINT', stop);
try {
  const business = createAgentBusiness(system);
  const selected = createConfiguredEngine({
    configPath,
    runtimePath,
    mode: real && ['start', 'auto', 'answer', 'continue'].includes(command) ? 'real' : 'script',
    scripts: {
      manual: createLearningScript,
      langchain: () => new LearningScriptModel(createLearningScript()),
    },
  });
  console.log('engine/model:', selected.label);
  const agent = createLearningAgent(business, {
    configPath,
    engine: selected.engine,
    events(event) {
      if (event.type !== 'model_delta') {
        console.error('agent:', JSON.stringify(event));
      }
    },
  });
  const base = () => ({ userId: persistentUser, requestId: randomUUID() });
  async function run(action: LearningAction) {
    const result = await agent.run(action, cancellation.signal);
    if (
      cancellation.signal.aborted &&
      result.snapshot?.session.status !== 'completed' &&
      result.snapshot
    ) {
      await agent.run({ ...base(), action: 'interrupt', sessionId: result.snapshot.session.id });
    }
    console.log(
      JSON.stringify(
        result.snapshot ?? { status: result.status, message: result.message },
        null,
        2,
      ),
    );
    console.log('result:', result.status, result.task?.reason ?? '');
    if (
      result.status !== 'display' &&
      (result.status !== 'task' || result.task?.reason !== 'completed')
    ) {
      process.exitCode = 1;
    }
    return result;
  }
  console.log(
    real
      ? '真实模型 + SQLite/全文检索；固定资料为本地模拟。'
      : '预设模型评价 + 真实 SQLite/全文检索；不是实时资讯。',
  );
  console.log('database:', config.databasePath);
  if (command === 'init' || command === 'update') {
    const version = command === 'init' ? 1 : Number(argumentsList[1] ?? 2);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new Error('Version must be a positive integer');
    }
    console.log(publishAgentFixture(system, version));
  } else if (command === 'start' || command === 'auto') {
    if (command === 'auto') {
      publishAgentFixture(system);
    }
    const started = await run({
      ...base(),
      action: 'start',
      topic: argumentsList[1] ?? 'Agent',
      availableMinutes: 20,
      goal: '理解 Agent 工具循环',
    });
    if (command === 'auto') {
      const snapshot = started.snapshot;
      assert.equal(snapshot?.currentStep?.status, 'awaiting_answer');
      const sessionId = snapshot!.session.id;
      const stepId = snapshot!.currentStep!.id;
      const answer: LearningAction = {
        ...base(),
        action: 'submit_answer',
        sessionId,
        stepId,
        answer: 'Runtime 执行工具，业务层保存学习状态。',
      };
      const completed = await run(answer);
      assert.equal(completed.snapshot?.session.status, 'completed');
      const repeated = await agent.run({ ...answer, requestId: randomUUID() });
      assert.equal(repeated.status, 'display');
      assert.deepEqual(repeated.snapshot?.completion, completed.snapshot?.completion);
      const conflict = await agent.run({
        ...answer,
        requestId: randomUUID(),
        answer: '另一个答案',
      });
      assert.equal(conflict.status, 'conflict');
      console.log('auto: persisted completion, duplicate answer and conflict checked');
    }
  } else {
    const sessionId = argumentsList[1];
    if (!sessionId) {
      throw new Error('Expected sessionId');
    }
    if (command === 'show') {
      console.log(
        JSON.stringify(
          system.learning.context.getSteps(persistentUser, sessionId, { offset: 0, limit: 100 }),
          null,
          2,
        ),
      );
      console.log(JSON.stringify(business.context.getSession(persistentUser, sessionId), null, 2));
    } else if (command === 'answer') {
      const stepId = argumentsList[2];
      const answer = argumentsList[3];
      if (!stepId || !answer) {
        throw new Error('Expected answer sessionId stepId "original answer"');
      }
      await run({ ...base(), action: 'submit_answer', sessionId, stepId, answer });
    } else if (command === 'resume' || command === 'continue' || command === 'interrupt') {
      await run({ ...base(), action: command, sessionId });
    } else {
      throw new Error(
        'Commands: init | update [version] | auto | start [topic] | show/resume/continue/interrupt sessionId | answer sessionId stepId "answer"',
      );
    }
  }
} finally {
  process.removeListener('SIGINT', stop);
  await system.close();
}
