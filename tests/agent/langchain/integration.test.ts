import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { loadRuntimeConfig } from '../../../src/bootstrap/agent/engines/config.js';
import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import {
  LearningScriptModel,
  createScriptEngine,
} from '../../../fixtures/agent/langchain/script.js';
import { compareChat } from '../../../scripts/support/langchain/comparison.js';
import { chatFixture } from '../../support/chat-api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { createChatReadUnit, openChatApi } from '../../../src/bootstrap/chat/api.js';
import { publishAgentFixture } from '../../../scripts/support/agent/persistent-fixture.js';
import type { TaskSnapshot } from '../../../src/infrastructure/http/chat/dto.js';

test('runtime config is strict, startup selection is fixed, script injection is explicit and errors never fallback', () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-runtime-test-'));
  try {
    assert.equal(
      loadRuntimeConfig().engine,
      JSON.parse(readFileSync('config/agent-runtime.json', 'utf8')).engine,
    );
    const runtimePath = join(directory, 'runtime.json');
    const configPath = join(directory, 'model.json');
    const config = JSON.parse(readFileSync('config/agent-model.json', 'utf8'));
    config.apiKeyEnv = 'STUDY_TEST_ABSENT_KEY_' + Date.now();
    writeFileSync(configPath, JSON.stringify(config));
    for (const value of [null, [], {}, { engine: 'unknown' }, { engine: 'manual', typo: true }]) {
      writeFileSync(runtimePath, JSON.stringify(value));
      assert.throws(() => loadRuntimeConfig(runtimePath));
    }
    writeFileSync(runtimePath, '{');
    assert.throws(() => loadRuntimeConfig(runtimePath));
    for (const engine of ['manual', 'langchain'] as const) {
      writeFileSync(runtimePath, JSON.stringify({ engine }));
      assert.throws(() => createConfiguredEngine({ runtimePath, configPath }), /credential/);
      assert.throws(() => createConfiguredEngine({ runtimePath, mode: 'script' }), /explicit/);
      const called: string[] = [];
      const selected = createConfiguredEngine({
        runtimePath,
        mode: 'script',
        scripts: {
          manual: () => {
            called.push('manual');
            return createChatScript();
          },
          langchain: () => {
            called.push('langchain');
            return new LearningScriptModel(createChatScript());
          },
        },
      });
      assert.deepEqual(called, [engine]);
      assert.equal(selected.engine.name, engine);
      assert.equal(selected.label, `${engine} / offline-script`);
      writeFileSync(runtimePath, JSON.stringify({ engine: 'invalid-after-start' }));
      assert.equal(selected.engine.name, engine);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('configured engines produce equivalent persisted chat facts and execute both loops', async () => {
  const manual = await compareChat('manual');
  const langchain = await compareChat('langchain');
  assert.deepEqual(langchain.facts, manual.facts);
  assert.deepEqual(langchain.runs, manual.runs);
  assert.ok(langchain.runs.length >= 2);
  assert.ok(langchain.runs.some((run) => run.tools.includes('complete_session')));
});

for (const engineName of ['manual', 'langchain'] as const) {
  test(`${engineName}: stopping a follow-up discards late text and preserves the pending question`, async () => {
    const script = createChatScript();
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fixture = await chatFixture(
      createScriptEngine(engineName, async (context, signal) => {
        if (context.system.startsWith('CHAT_FOLLOW_UP')) {
          entered();
          await pending;
          return { kind: 'final', text: 'late text must not be saved' };
        }
        return script(context, signal);
      }),
    );
    try {
      await fixture.finished((await fixture.post('学习 Agent')).data.task.taskId);
      const follow = await fixture.post('追问：Runtime 是什么？');
      await ready;
      const response = await fetch(`${fixture.base}/tasks/${follow.data.task.taskId}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          expectedChatId: (
            (await fetch(fixture.base + '/chat').then((r) => r.json())) as {
              data: { chatId: string };
            }
          ).data.chatId,
        }),
      });
      assert.equal(response.status, 202);
      release();
      const stopped = await fixture.finished(follow.data.task.taskId);
      assert.equal(stopped.status, 'cancelled');
      assert.equal(stopped.savedMessages.length, 1);
      const inspect = openBusinessSystem(fixture.business);
      try {
        const sessionId = createChatReadUnit(inspect).run(
          (work) =>
            work.tasks.getPointer({
              userId: 'alice',
              chatId: stopped.chatId,
            }).currentSessionId,
        )!;
        assert.equal(
          inspect.learning.context.getSession('alice', sessionId).currentStep?.status,
          'awaiting_answer',
        );
      } finally {
        await inspect.close();
      }
    } finally {
      release();
      await fixture.close();
    }
  });

  test(`${engineName}: original answer and historical citations survive publication and read-only restart`, async () => {
    const fixture = await chatFixture(createScriptEngine(engineName, createChatScript()));
    try {
      const accepted = await fixture.post('学习 Agent');
      const first = await fixture.finished(accepted.data.task.taskId);
      const question = first.savedMessages.find((message) => message.citations.length)!;
      assert.ok(question);
      const inspect = openBusinessSystem(fixture.business);
      let sessionId: string;
      let stepId: string;
      try {
        sessionId = createChatReadUnit(inspect).run(
          (work) =>
            work.tasks.getPointer({
              userId: 'alice',
              chatId: first.chatId,
            }).currentSessionId,
        )!;
        stepId = inspect.learning.context.getSession('alice', sessionId).currentStep!.id;
        publishAgentFixture(inspect, 2);
      } finally {
        await inspect.close();
      }
      const answer = '回答：  Runtime 执行工具。😀\n保留原文  ';
      const posted = await fixture.post(answer);
      const done = await fixture.finished(posted.data.task.taskId);
      assert.equal(done.status, 'completed');
      assert.equal(posted.data.userMessage.content, answer);
      const saved = openBusinessSystem(fixture.business);
      try {
        assert.equal(
          saved.learning.context.getSubmission('alice', sessionId, stepId)?.answer,
          answer,
        );
      } finally {
        await saved.close();
      }
      assert.deepEqual(
        done.savedMessages.find((message) => message.messageId === question.messageId)?.citations,
        question.citations,
      );
      assert.equal((await fixture.post(answer, posted.requestId)).data.task.taskId, done.taskId);
      await fixture.api.close();
      const api = await openChatApi({ userId: 'alice', port: 0, business: fixture.business });
      try {
        assert.ok(api.address && typeof api.address === 'object');
        const base = `http://127.0.0.1:${api.address.port}/api/v1`;
        const body = (await (await fetch(base + '/tasks/' + done.taskId)).json()) as {
          data: TaskSnapshot;
        };
        assert.deepEqual(body.data.savedMessages, done.savedMessages);
        assert.equal((await fetch(base + '/chat/messages', { method: 'POST' })).status, 405);
      } finally {
        await api.close();
      }
    } finally {
      await fixture.close();
    }
  });

  test(`${engineName}: no evidence terminates without invented learning steps`, async () => {
    const fixture = await chatFixture(
      createScriptEngine(engineName, createChatScript()),
      5000,
      false,
    );
    try {
      const result = await fixture.finished((await fixture.post('学习 Agent')).data.task.taskId);
      assert.equal(result.status, 'completed');
      assert.equal(result.outcome, 'no_evidence');
      assert.equal(result.runtimeReason, 'no_evidence');
      assert.ok(result.savedMessages.every((message) => message.citations.length === 0));
    } finally {
      await fixture.close();
    }
  });

  test(`${engineName}: learning CLI entries load runtime config and finish offline`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'study-cli-test-'));
    try {
      const runtimePath = join(directory, 'runtime.json');
      writeFileSync(runtimePath, JSON.stringify({ engine: engineName }));
      for (const [file, args] of [
        ['learning-demo.js', ['--auto']],
        ['agent-learning-demo.js', ['auto', '--dir', join(directory, 'persistent')]],
      ] as const) {
        const result = await promisify(execFile)(
          process.execPath,
          ['dist/scripts/demo/agent/' + file, ...args, '--runtime', runtimePath],
          { timeout: 20_000, maxBuffer: 2_000_000 },
        );
        assert.ok(result.stdout.includes(`engine/model: ${engineName} / offline-script`));
        assert.ok(result.stdout.includes('completed'));
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
