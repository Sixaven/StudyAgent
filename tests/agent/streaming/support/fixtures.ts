import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBusinessSystem } from '../../../../src/bootstrap/business.js';
import { loadConfig } from '../../../../src/bootstrap/config.js';
import type { ChatBusiness } from '../../../../src/agent/chat/contracts.js';
import type { ModelAction } from '../../../../src/agent/contracts.js';
import type { EngineName } from '../../../../src/agent/engines/contracts.js';
import { createManualEngine } from '../../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../../src/agent/engines/langchain/engine.js';
import { createChatModel } from '../../../../src/infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../../../src/infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../../src/infrastructure/models/model-config.js';
import type { ExternalTask } from '../../../../src/application/chat/contracts.js';
import type { ExecutionHooks } from '../../../../src/application/chat/services/execution.js';
import {
  persistentSource,
  publishAgentFixture,
} from '../../../../scripts/support/agent/persistent-fixture.js';

export function localBusiness() {
  const directory = mkdtempSync(join(tmpdir(), 'agent-stream-'));
  const config = loadConfig({
    STUDY_DATABASE_PATH: join(directory, 'test.sqlite'),
    STUDY_RAW_FILES_PATH: join(directory, 'raw'),
  });
  const system = openBusinessSystem({ config, sources: [persistentSource] });
  publishAgentFixture(system);
  const chat = system.learning.chat.getOrCreate('learner');
  const business: ChatBusiness = {
    learning: { ...system.learning, knowledge: system.knowledge.query },
    messages: system.learning.chat,
    writes: system.learning.chatLearning,
  };
  function task(text = '学习 Agent'): ExternalTask {
    const requestId = randomUUID();
    const taskId = randomUUID();
    const user = system.learning.chat.appendUser({
      userId: 'learner',
      chatId: chat.id,
      requestId,
      taskId,
      operationId: requestId + ':user',
      content: text,
    });
    return {
      userId: 'learner',
      chatId: chat.id,
      requestId,
      taskId,
      userMessageId: user.id,
      kind: 'send',
      parentTaskId: null,
      runtimeTaskId: null,
      action: null,
      revision: 1,
      status: 'running',
      outcome: null,
      runtimeReason: null,
      reason: null,
      error: null,
      canRetry: false,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    };
  }
  return {
    system,
    business,
    chat,
    task,
    async close() {
      await system.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function frame(delta: unknown, finish: string | null, responseId: string): string {
  return (
    'data: ' +
    JSON.stringify({
      id: responseId,
      object: 'chat.completion.chunk',
      model: 'offline',
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  );
}

export function streamedEngine(name: EngineName, next: (request: number) => ModelAction) {
  let requests = 0;
  const request: typeof fetch = async () => {
    const requestNumber = requests++;
    const action = next(requestNumber);
    const responseId = 'offline-' + requestNumber;
    const frames: string[] = [frame({ role: 'assistant' }, null, responseId)];
    if (action.kind === 'final') {
      for (let offset = 0; offset < action.text.length; offset += 5) {
        frames.push(frame({ content: action.text.slice(offset, offset + 5) }, null, responseId));
      }
    } else {
      const argumentsText = action.calls.map((call) => JSON.stringify(call.arguments));
      const length = Math.max(...argumentsText.map((text) => text.length));
      for (let offset = 0; offset < length; offset += 7) {
        for (let index = 0; index < action.calls.length; index += 1) {
          const call = action.calls[index]!;
          const text = argumentsText[index]!;
          if (offset < text.length) {
            frames.push(
              frame(
                {
                  tool_calls: [
                    {
                      index,
                      ...(offset === 0 ? { id: call.callId, type: 'function' } : {}),
                      function: {
                        ...(offset === 0 ? { name: call.name } : {}),
                        arguments: text.slice(offset, offset + 7),
                      },
                    },
                  ],
                },
                null,
                responseId,
              ),
            );
          }
        }
      }
    }
    frames.push(frame({}, action.kind === 'final' ? 'stop' : 'tool_calls', responseId));
    frames.push('data: [DONE]\n\n');
    return new Response(frames.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const config = loadModelConfig();
  const options = { environment: { [config.apiKeyEnv]: 'offline' }, fetch: request };
  const engine =
    name === 'manual'
      ? createManualEngine(createChatModel(config, options))
      : createLangChainEngine(createLangChainChatModel(config, options));
  return { engine, requests: () => requests };
}

export function recordingHooks() {
  const previews: { sourceId: string; order: number; text: string }[] = [];
  const saved: { sourceId: string; messageId: string }[] = [];
  const discarded: { sourceId: string; reason: string }[] = [];
  let sessionId: string | null = null;
  let savedCount = 0;
  const hooks: ExecutionHooks = {
    resolved() {},
    runtime() {},
    progress() {},
    session(id) {
      sessionId = id;
    },
    preview(input) {
      previews.push(input);
      return input.sourceId;
    },
    discardPreview(sourceId, reason) {
      discarded.push({ sourceId, reason });
    },
    saved(reply) {
      savedCount += 1;
      if (reply) {
        saved.push(reply);
      }
    },
  };
  return {
    hooks,
    previews,
    saved,
    discarded,
    sessionId: () => sessionId,
    savedCount: () => savedCount,
  };
}
