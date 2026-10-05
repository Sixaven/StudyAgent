import { parseArgs } from 'node:util';
import { loadConfig } from '../../src/bootstrap/config.js';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadModelConfig } from '../../src/infrastructure/models/model-config.js';
import { createConfiguredEngine } from '../../src/bootstrap/agent/engines/factory.js';
import { LearningScriptModel } from '../../fixtures/agent/langchain/script.js';
import { loadRuntimeConfig } from '../../src/bootstrap/agent/engines/config.js';
import { createChatScript } from '../../fixtures/agent/chat-script.js';
import { publishAgentFixture } from '../support/agent/persistent-fixture.js';
import type { AgentEngine } from '../../src/agent/engines/contracts.js';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '3000' },
    user: { type: 'string', default: 'local-user' },
    dir: { type: 'string' },
    mode: { type: 'string', default: 'read' },
    config: { type: 'string', default: 'config/agent-model.json' },
    runtime: { type: 'string', default: 'config/agent-runtime.json' },
  },
});
if (
  !/^\d+$/.test(values.port!) ||
  Number(values.port) < 1 ||
  Number(values.port) > 65535 ||
  !values.host!.trim() ||
  (values.dir !== undefined && !values.dir.trim())
) {
  throw new Error('Expected nonempty host/dir and port 1..65535');
}
const config = loadConfig(process.env, process.cwd(), values.dir);
if (!['read', 'script', 'real'].includes(values.mode!)) {
  throw new Error('mode must be read, script or real');
}
let engine: AgentEngine | undefined;
let modelConfig: ReturnType<typeof loadModelConfig> | undefined;
let label = 'read-only';
if (values.mode === 'read') {
  label = loadRuntimeConfig(values.runtime).engine + ' / read-only';
} else {
  const selected = createConfiguredEngine({
    runtimePath: values.runtime!,
    configPath: values.config!,
    mode: values.mode as 'script' | 'real',
    scripts: {
      manual: createChatScript,
      langchain: () => new LearningScriptModel(createChatScript()),
    },
  });
  engine = selected.engine;
  modelConfig = selected.config;
  label = selected.label;
  if (values.mode === 'script') {
    const fixtureSystem = openBusinessSystem({ config });
    try {
      publishAgentFixture(fixtureSystem);
    } finally {
      await fixtureSystem.close();
    }
  }
}
const api = await openChatApi({
  serviceMode: values.mode as 'read' | 'script' | 'real',
  userId: values.user!,
  host: values.host!,
  port: Number(values.port),
  business: { config },
  diagnostic: (record) => {
    console.error(JSON.stringify({ type: 'agent_context', ...record }));
  },
  modelName: values.mode === 'real' ? modelConfig!.model : 'offline-script',
  ...(engine ? { engine } : {}),
  ...(modelConfig
    ? {
        modelTimeoutMs: modelConfig.modelTimeoutMs,
        context: {
          totalTokens: modelConfig.contextTokens,
          outputTokens: modelConfig.maxOutputTokens,
          protocolTokens: modelConfig.protocolTokens ?? 1024,
        },
      }
    : {}),
});
console.log(`Chat API v0.4 (${values.mode}): http://${values.host}:${values.port}/api/v1/chat`);
console.log(`Database: ${config.databasePath}; user: ${values.user}; engine/model: ${label}`);
console.log(`Raw files: ${config.rawFilesPath}`);
if (values.mode === 'script') {
  console.log('脚本模型与本地模拟资料，仅用于协议/持久化验收，不代表真实教学质量。');
}
if (api.pendingTaskId) {
  console.warn(
    `检测到遗留活跃任务 ${api.pendingTaskId}：已核对保存成果并标记 server_restarted，写入口已开放。`,
  );
}
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!closing) {
      closing = true;
      // If shutdown cannot finish, leave durable facts for startup reconciliation.
      const deadline = setTimeout(() => {
        console.error(
          '关闭超过 10 秒，强制退出；下次启动核对任务及重置回执，未完成重置使用原 ID 恢复。',
        );
        process.exit(1);
      }, 10_000);
      void api
        .close()
        .catch(() => {
          process.exitCode = 1;
        })
        .finally(() => clearTimeout(deadline));
    }
  });
}
