import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { openChatApi } from '../../../src/bootstrap/chat/api.js';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { loadSources } from '../../../src/bootstrap/ingestion.js';
import { loadTopicCatalog, prepareTopicCatalog } from '../../../src/bootstrap/learning/catalog.js';
import {
  checkCoverage,
  hasCoverageGaps,
  loadCoverage,
} from '../../../src/bootstrap/learning/coverage.js';
import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createLearningScript } from '../../../fixtures/agent/scenarios.js';
import type { Model } from '../../../src/agent/contracts.js';
import type { TaskSnapshot } from '../../../src/infrastructure/http/chat/dto.js';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'offline' },
    config: { type: 'string' },
    runtime: { type: 'string' },
  },
});
if (!['offline', 'sources', 'live'].includes(values.mode!)) {
  throw new Error('mode must be offline, sources or live');
}

if (values.mode === 'offline') {
  console.log('离线固定响应 + 临时 SQLite；不代表真实教材或模型质量。');
  const file = fileURLToPath(
    new URL('../../../tests/integration/learning-materials.test.js', import.meta.url),
  );
  const child = spawn(process.execPath, ['--test', file], { stdio: 'inherit' });
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} else {
  const modelConfig = loadModelConfig(values.config);
  if (values.mode === 'live' && !process.env[modelConfig.apiKeyEnv]?.trim()) {
    throw new Error(`真实模型验收未执行：缺少环境变量 ${modelConfig.apiKeyEnv}`);
  }
  const directory = mkdtempSync(join(tmpdir(), 'study-materials-acceptance-'));
  const config = loadConfig({}, process.cwd(), directory);
  const sources = loadSources().filter((source) => source.kind === 'documents');
  const entries = loadCoverage(sources);
  console.log(`模式 ${values.mode}; 隔离数据保留用于复核：${directory}`);
  console.log(
    values.mode === 'live'
      ? '官方资料 + 真实模型；教学充分性仍需人工复核。'
      : '官方资料 + 脚本模型；不代表真实模型教学质量。',
  );
  const business = { config, sources };
  const system = openBusinessSystem(business);
  const versions = new Map<string, Set<string>>();
  try {
    prepareTopicCatalog(system.learning.topics, loadTopicCatalog());
    const ingestion = await system.ingestion.run();
    console.log(JSON.stringify({ ingestion }));
    assert.equal(ingestion.sources.length, sources.length);
    assert.ok(
      ingestion.sources.every((source) => source.status === 'completed' && source.published === 1),
      '官方页面采集失败',
    );
    const report = checkCoverage(
      {
        topics: system.learning.topics,
        history: system.management.history,
        query: system.knowledge.query,
      },
      entries,
    );
    console.log(
      JSON.stringify({
        coverage: report.map((entry) => ({
          ...entry,
          questions: entry.questions.map((question) => ({
            ...question,
            evidence: question.evidence.map((item) => ({
              versionId: item.documentVersionId,
              chunkId: item.chunkId,
            })),
            expectedEvidence: question.expectedEvidence.map((item) => ({
              versionId: item.documentVersionId,
              chunkId: item.chunkId,
              location: item.location,
            })),
          })),
        })),
      }),
    );
    assert.equal(hasCoverageGaps(report), false, '检索覆盖存在缺口');
    for (const entry of report) {
      const topicVersions = new Set<string>();
      for (const material of entry.materials) {
        topicVersions.add(material.versionId!);
      }
      versions.set(entry.topicId, topicVersions);
    }
  } finally {
    await system.close();
  }

  for (const [index, entry] of entries.entries()) {
    const topic = loadTopicCatalog().find((item) => item.id === entry.topicId)!;
    const userId = `materials-${index}`;
    const scripted = createLearningScript();
    const model: Model = async (context, signal) => {
      if (context.system.startsWith('CHAT_ROUTER')) {
        return {
          kind: 'final',
          text: JSON.stringify({
            action: 'start',
            topic: topic.name,
            goal: '理解基础原理',
            availableMinutes: 20,
          }),
        };
      }
      const result = await scripted(context, signal);
      if (result.kind === 'tools') {
        return {
          ...result,
          calls: result.calls.map((call) => {
            if (call.name === 'search_evidence') {
              return { ...call, arguments: { query: entry.questions[0]!.query, count: 3 } };
            }
            if (call.name === 'save_step') {
              return {
                ...call,
                arguments: {
                  ...(call.arguments as Record<string, unknown>),
                  content: `脚本验收题（不是模型教学）：请根据引用解释 ${topic.name} 的基础原理。`,
                },
              };
            }
            return call;
          }),
        };
      }
      return result;
    };
    const engine =
      values.mode === 'live'
        ? createConfiguredEngine({
            ...(values.config ? { configPath: values.config } : {}),
            ...(values.runtime ? { runtimePath: values.runtime } : {}),
            mode: 'real',
          }).engine
        : undefined;
    const api = await openChatApi({
      serviceMode: values.mode === 'live' ? 'real' : 'script',
      modelName: values.mode === 'live' ? modelConfig.model : 'offline-script',
      userId,
      port: 0,
      business,
      ...(engine ? { engine } : { model }),
      modelTimeoutMs: modelConfig.modelTimeoutMs,
      context: configuredContext(modelConfig),
    });
    let final: TaskSnapshot | undefined;
    try {
      assert.ok(api.address && typeof api.address === 'object');
      const base = `http://127.0.0.1:${api.address.port}/api/v1`;
      const initial = await fetch(base + '/chat');
      assert.equal(initial.status, 200);
      const expectedChatId = ((await initial.json()) as { data: { chatId: string } }).data.chatId;
      const accepted = await fetch(base + '/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          expectedChatId,
          text: `我想学习 ${topic.name} 的原理，今天有20分钟，请依据资料出一道入门题。`,
        }),
      });
      assert.equal(accepted.status, 202);
      const body = (await accepted.json()) as { data: { task: TaskSnapshot } };
      for (let attempt = 0; attempt < 240; attempt += 1) {
        const response = await fetch(base + '/tasks/' + body.data.task.taskId);
        assert.equal(response.status, 200);
        final = ((await response.json()) as { data: TaskSnapshot }).data;
        if (!['running', 'stopping'].includes(final.status)) {
          break;
        }
        await setTimeout(1000);
      }
      console.log(
        JSON.stringify({
          topic: topic.name,
          status: final?.status,
          reason: final?.reason,
          taskId: final?.taskId,
          savedMessageIds: final?.savedMessages.map((message) => message.messageId),
        }),
      );
      assert.equal(
        final?.status,
        'completed',
        '教学交付失败，保留数据库以定位，不自动重试掩盖失败',
      );
      assert.ok(
        final.savedMessages.some(
          (message) =>
            message.role === 'assistant' &&
            message.citations.some((citation) =>
              versions.get(entry.topicId)!.has(citation.documentVersionId),
            ),
        ),
      );
    } finally {
      await api.close();
    }
    const reopened = openBusinessSystem(business);
    try {
      const chat = reopened.learning.chat.getOrCreate(userId);
      const page = reopened.learning.chat.getMessages({ userId, chatId: chat.id });
      assert.ok(
        final!.savedMessages.every((message) =>
          page.messages.some((saved) => saved.id === message.messageId),
        ),
      );
      const linked = page.links.find((link) => link.kind === 'step');
      assert.ok(linked);
      const snapshot = reopened.learning.context.getSession(userId, linked.sessionId);
      assert.equal(snapshot.session.topicId, topic.id);
      assert.ok(snapshot.session.goal.trim());
      assert.equal(
        hasCoverageGaps(
          checkCoverage(
            {
              topics: reopened.learning.topics,
              history: reopened.management.history,
              query: reopened.knowledge.query,
            },
            entries,
          ),
        ),
        false,
      );
    } finally {
      await reopened.close();
    }
  }
  console.log(
    '两主题 HTTP、正式消息、引用与重启恢复检查完成；内容充分性需按 coverage.json 核心要点复核。',
  );
}
