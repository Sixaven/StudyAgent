import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadConfig } from '../../src/bootstrap/config.js';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadModelConfig } from '../../src/infrastructure/models/model-config.js';
import { createChatModel } from '../../src/infrastructure/models/chat-model.js';
import { createChatScript } from '../../fixtures/agent/chat-script.js';
import { publishAgentFixture } from '../support/agent/persistent-fixture.js';
import type { Model } from '../../src/agent/contracts.js';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '3000' },
    user: { type: 'string', default: 'local-user' },
    dir: { type: 'string', default: 'var/chat-api' },
    mode: { type: 'string', default: 'read' },
    config: { type: 'string', default: 'config/agent-model.json' },
  },
});
if (
  !/^\d+$/.test(values.port!) ||
  Number(values.port) < 1 ||
  Number(values.port) > 65535 ||
  !values.host!.trim() ||
  !values.dir!.trim()
) {
  throw new Error('Expected nonempty host/dir and port 1..65535');
}
const config = loadConfig({
  ...process.env,
  STUDY_DATABASE_PATH: resolve(values.dir!, 'studyagent.sqlite'),
  STUDY_RAW_FILES_PATH: resolve(values.dir!, 'raw'),
});
if (!['read', 'script', 'real'].includes(values.mode!)) {
  throw new Error('mode must be read, script or real');
}
let model: Model | undefined;
let modelConfig: ReturnType<typeof loadModelConfig> | undefined;
if (values.mode === 'real') {
  modelConfig = loadModelConfig(values.config);
  model = createChatModel(modelConfig);
} else if (values.mode === 'script') {
  const fixtureSystem = openBusinessSystem({ config });
  try {
    publishAgentFixture(fixtureSystem);
  } finally {
    await fixtureSystem.close();
  }
  model = createChatScript();
}
const api = await openChatApi({
  userId: values.user!,
  host: values.host!,
  port: Number(values.port),
  business: { config },
  ...(model ? { model } : {}),
  ...(modelConfig
    ? {
        modelTimeoutMs: modelConfig.modelTimeoutMs,
        context: {
          totalTokens: modelConfig.contextTokens,
          outputTokens: modelConfig.maxOutputTokens,
        },
      }
    : {}),
});
console.log(`Chat API M6 (${values.mode}): http://${values.host}:${values.port}/api/v1/chat`);
console.log(`Database: ${config.databasePath}; user: ${values.user}; model: ${values.mode}`);
if (values.mode === 'script') {
  console.log('脚本模型与本地模拟资料，仅用于协议/持久化验收，不代表真实教学质量。');
}
if (api.pendingTaskId) {
  console.warn(
    `检测到遗留活跃任务 ${api.pendingTaskId}：恢复核对未实现，初始化未完成，仅开放读取。`,
  );
}
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!closing) {
      closing = true;
      void api.close().catch(() => {
        process.exitCode = 1;
      });
    }
  });
}
