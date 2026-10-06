import { configuredContext } from '../../../src/bootstrap/agent/counting/configured-counter.js';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../../src/infrastructure/models/langchain/model.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { chatFixture } from '../../support/langchain/chat-fixture.js';

const config = loadModelConfig();
assert.ok(process.env[config.apiKeyEnv]?.trim(), 'Missing configured model credential');
for (const name of ['manual', 'langchain'] as const) {
  const engine =
    name === 'manual'
      ? createManualEngine(createChatModel(config))
      : createLangChainEngine(createLangChainChatModel(config));
  const fixture = await chatFixture(engine, 180000, true, {
    modelTimeoutMs: config.modelTimeoutMs,
    modelName: config.model,
    context: configuredContext(config),
  });
  try {
    for (const text of [
      '请开始学习 Agent，学习时间20分钟，目标是理解工具调用与运行循环。',
      '追问：Agent Runtime 怎样保证工具调用经过校验？',
    ]) {
      const started = performance.now();
      const accepted = await fixture.post(text);
      assert.equal(accepted.response.status, 202);
      const taskId = accepted.data.task.taskId;
      const response = await fetch(fixture.base + '/tasks/' + taskId + '/events', {
        signal: AbortSignal.timeout(180000),
      });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      const previews = new Map<string, { text: string; at: number }>();
      let previewCount = 0;
      let associations = 0;
      let firstPreviewMs: number | null = null;
      const records: object[] = [];
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          pending += decoder.decode(chunk.value, { stream: true });
          let boundary: number;
          while ((boundary = pending.indexOf('\n\n')) >= 0) {
            const frame = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            const event = frame
              .split('\n')
              .find((line) => line.startsWith('event: '))
              ?.slice(7);
            const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
            if (!dataLine) {
              continue;
            }
            const data = JSON.parse(dataLine.slice(6));
            const now = performance.now() - started;
            if (event === 'reply_preview') {
              previewCount++;
              firstPreviewMs ??= now;
              if (!previews.has(data.preview.draftId)) {
                previews.set(data.preview.draftId, { text: data.preview.text, at: now });
              }
            } else if (event === 'message_saved' && data.committedDraftId) {
              const preview = previews.get(data.committedDraftId);
              assert.ok(preview, 'Saved draft must have appeared on this connection');
              assert.ok(preview.at < now);
              assert.notEqual(preview.text, data.message.content, 'First preview must be partial');
              associations++;
              records.push({
                draftId: data.committedDraftId,
                messageId: data.message.messageId,
                partialToSaveMs: Math.round(now - preview.at),
              });
            }
          }
        }
      } finally {
        await reader.cancel();
      }
      const terminal = await fixture.finished(taskId);
      assert.equal(terminal.status, 'completed', JSON.stringify(terminal.error));
      assert.ok(previewCount > 0, 'No streamed body received');
      assert.ok(associations > 0, 'No exact saved message association received');
      assert.deepEqual(terminal.previews, []);
      console.log(
        JSON.stringify({
          engine: name,
          model: config.model,
          scenario: text.startsWith('追问') ? 'follow_up' : 'learning',
          status: terminal.status,
          previewCount,
          associations,
          firstPreviewMs: Math.round(firstPreviewMs!),
          durationMs: Math.round(performance.now() - started),
          records,
        }),
      );
    }
  } finally {
    await fixture.close();
  }
}
