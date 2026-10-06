import { configuredContext } from '../../src/bootstrap/agent/counting/configured-counter.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { loadModelConfig } from '../../src/infrastructure/models/model-config.js';
import { createChatModel } from '../../src/infrastructure/models/chat-model.js';
import { persistentSource, publishAgentFixture } from '../support/agent/persistent-fixture.js';
import type { TaskSnapshot } from '../../src/infrastructure/http/chat/dto.js';

const { values } = parseArgs({
  options: {
    real: { type: 'boolean', default: false },
    config: { type: 'string', default: 'config/agent-model.json' },
  },
});

if (!values.real) {
  console.log(
    '脚本模型模式：聊天 0.4 / 调试 1.0；真实本地 HTTP、SSE、SQLite、重置闭环与子进程恢复；不调用付费模型。',
  );
  const files = ['reading', 'acceptance', 'events', 'lifecycle'].map((name) =>
    fileURLToPath(new URL(`../../tests/integration/chat-api/${name}.test.js`, import.meta.url)),
  );
  files.push(
    ...['environment', 'trace', 'context'].map((name) =>
      fileURLToPath(new URL('../../tests/integration/debug/' + name + '.test.js', import.meta.url)),
    ),
  );
  files.push(
    ...['storage', 'coordinator', 'recovery'].map((name) =>
      fileURLToPath(
        new URL('../../tests/integration/debug/reset/' + name + '.test.js', import.meta.url),
      ),
    ),
  );
  const child = spawn(process.execPath, ['--test', ...files], { stdio: 'inherit' });
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} else {
  const modelConfig = loadModelConfig(values.config);
  if (!process.env[modelConfig.apiKeyEnv]?.trim()) {
    console.log(`未执行真实模型验收：缺少环境变量 ${modelConfig.apiKeyEnv}。`);
    process.exitCode = 2;
  } else {
    console.log(
      '真实模型模式：使用临时数据库和明确标记的模拟资料，验证 HTTP 教学回复；故障注入请另跑脚本模式。',
    );
    const directory = mkdtempSync(join(tmpdir(), 'study-chat-real-'));
    const business = {
      config: loadConfig({
        STUDY_DATABASE_PATH: join(directory, 'test.sqlite'),
        STUDY_RAW_FILES_PATH: join(directory, 'raw'),
      }),
      sources: [persistentSource],
    };
    const system = openBusinessSystem(business);
    try {
      publishAgentFixture(system);
    } finally {
      await system.close();
    }
    const api = await openChatApi({
      userId: 'acceptance',
      port: 0,
      business,
      serviceMode: 'real',
      modelName: modelConfig.model,
      model: createChatModel(modelConfig),
      modelTimeoutMs: modelConfig.modelTimeoutMs,
      context: configuredContext(modelConfig),
      diagnostic(record) {
        if (record.outcome !== 'usage') {
          return;
        }
        const actualInput = record.usage?.inputTokens ?? null;
        console.log(
          JSON.stringify({
            type: 'token_usage_comparison',
            model: modelConfig.model,
            stage: record.stage,
            round: record.round,
            tokenizer: record.budget.tokenizer ?? null,
            estimateUnit: record.budget.estimateUnit,
            estimatedInput: record.budget.estimatedInput,
            usage: record.usage ?? null,
            actualMinusEstimate:
              actualInput === null ? null : actualInput - record.budget.estimatedInput,
          }),
        );
      },
    });
    try {
      assert.ok(api.address && typeof api.address === 'object');
      const base = `http://127.0.0.1:${api.address.port}/api/v1`;
      assert.equal((await fetch(base + '/chat')).status, 200);
      const requestId = randomUUID();
      const response = await fetch(base + '/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          expectedChatId: (
            (await fetch(base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
          ).data.chatId,
          text: '我想学习 Agent，安排 20 分钟，请依据已有资料出一道入门题。',
        }),
      });
      assert.equal(response.status, 202);
      const accepted = (await response.json()) as { data: { task: TaskSnapshot } };
      const events = await fetch(base + '/tasks/' + accepted.data.task.taskId + '/events');
      assert.equal(events.status, 200);
      const eventText = events.text();
      void eventText.catch(() => {});
      let final: TaskSnapshot | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const query = await fetch(base + '/chat/requests/' + requestId);
        const body = (await query.json()) as { data: { task: TaskSnapshot } };
        if (!['running', 'stopping'].includes(body.data.task.status)) {
          final = body.data.task;
          break;
        }
        await setTimeout(1000);
      }
      assert.ok(final, '任务须在有限时间内结束');
      assert.equal(final.status, 'completed', '真实模型没有完成任务，请检查任务快照');
      assert.ok(final.savedMessages.some((m) => m.role === 'assistant'));
      assert.match(await eventText, /event: task_snapshot/);
      console.log(
        JSON.stringify({
          mode: 'real',
          taskId: final.taskId,
          outcome: final.outcome,
          savedMessages: final.savedMessages.length,
          note: '真实 HTTP 模型冒烟通过；HarmonyOS 设备联调未执行。',
        }),
      );
    } finally {
      await api.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
}
