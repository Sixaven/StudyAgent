import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { openChatApi } from '../../../src/bootstrap/chat/api.js';
import { persistentSource, publishAgentFixture } from '../agent/persistent-fixture.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import type { AgentEngine } from '../../../src/agent/engines/contracts.js';
import type { Model } from '../../../src/agent/contracts.js';
import type { TaskSnapshot, ChatMessageDto } from '../../../src/infrastructure/http/chat/dto.js';

export async function chatFixture(
  selected: Model | AgentEngine = createChatScript(),
  taskTimeoutMs = 5000,
  publish = true,
  modelOptions: Pick<
    Parameters<typeof openChatApi>[0],
    'context' | 'modelTimeoutMs' | 'diagnostic' | 'modelName' | 'debug' | 'serviceMode'
  > = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'study-chat-m6-'));
  const config = loadConfig({
    STUDY_DATABASE_PATH: join(directory, 'test.sqlite'),
    STUDY_RAW_FILES_PATH: join(directory, 'raw'),
  });
  const business = { config, sources: [persistentSource] };
  const system = openBusinessSystem(business);
  if (publish) {
    publishAgentFixture(system);
  } else {
    system.learning.topics.create({
      id: 'agent-m4-topic',
      name: 'Agent',
      aliases: [],
      parentId: null,
    });
  }
  await system.close();
  const api = await openChatApi({
    userId: 'alice',
    port: 0,
    business,
    ...(typeof selected === 'function' ? { model: selected } : { engine: selected }),
    taskTimeoutMs,
    ...modelOptions,
  });
  assert.ok(api.address && typeof api.address === 'object');
  const base = `http://127.0.0.1:${api.address.port}/api/v1`;
  const chatId = (
    (await fetch(base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
  ).data.chatId;
  const identities = new Map<string, string>();
  async function post(text: string, requestId: string = randomUUID()) {
    if (!identities.has(requestId)) {
      const current = (await fetch(base + '/chat').then((r) => r.json())) as {
        data: { chatId: string };
      };
      identities.set(requestId, current.data.chatId);
    }
    const response = await fetch(base + '/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, expectedChatId: identities.get(requestId), text }),
    });
    const body = (await response.json()) as {
      data: { userMessage: ChatMessageDto; task: TaskSnapshot };
      error: { code: string };
    };
    return { response, ...body, requestId };
  }
  async function finished(taskId: string) {
    for (let count = 0; count < Math.ceil(taskTimeoutMs / 10) + 100; count += 1) {
      const response = await fetch(base + '/tasks/' + taskId);
      const body = (await response.json()) as { data: TaskSnapshot };
      if (!['running', 'stopping'].includes(body.data.status)) {
        return body.data;
      }
      await setTimeout(10);
    }
    throw new Error('Task did not finish');
  }
  return {
    api,
    business,
    base,
    chatId,
    post,
    finished,
    async close() {
      await api.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
