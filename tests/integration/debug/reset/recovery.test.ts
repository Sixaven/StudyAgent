import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chatFixture } from '../../../../scripts/support/langchain/chat-fixture.js';
import { openChatApi } from '../../../../src/bootstrap/chat/api.js';
import { createChatScript } from '../../../../fixtures/agent/chat-script.js';
import { SqliteDatabase } from '../../../../src/infrastructure/sqlite/connection/database.js';

for (const stage of ['stopping', 'transaction', 'committed'] as const) {
  test(`crash at ${stage}: durable receipt and old chat determine safe recovery`, async () => {
    const f = await chatFixture();
    let child: ReturnType<typeof spawn> | undefined;
    let restarted: Awaited<ReturnType<typeof openChatApi>> | undefined;
    try {
      await f.finished((await f.post('学习 Agent')).data.task.taskId);
      await f.api.close();
      const worker = fileURLToPath(new URL('../../../support/debug-process.js', import.meta.url));
      child = spawn(process.execPath, [worker, f.business.config.databasePath, stage], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const messages: any[] = [];
      let error = '';
      let buffer = '';
      let wake: (() => void) | undefined;
      child.stdout!.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        while (buffer.includes('\n')) {
          const at = buffer.indexOf('\n');
          messages.push(JSON.parse(buffer.slice(0, at)));
          buffer = buffer.slice(at + 1);
        }
        wake?.();
      });
      child.stderr!.on('data', (chunk: Buffer) => {
        error += chunk.toString();
      });
      const wait = async (type: string) => {
        for (;;) {
          const message = messages.find((item) => item.type === type);
          if (message) {
            return message;
          }
          if (child!.exitCode !== null || child!.signalCode !== null) {
            throw new Error(error);
          }
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error('Missing ' + type + ': ' + error)),
              10000,
            );
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
      };
      const ready = await wait('ready');
      const base = `http://127.0.0.1:${ready.port}/api/v1`;
      const post = (url: string, body: unknown) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      let taskId: string | undefined;
      if (stage === 'stopping') {
        const accepted = (await post(base + '/chat/messages', {
          requestId: randomUUID(),
          expectedChatId: f.chatId,
          text: 'crash hold',
        }).then((r) => r.json())) as any;
        taskId = accepted.data.task.taskId;
        await wait('running');
      }
      const input = { requestId: randomUUID(), expectedChatId: f.chatId };
      const interrupted = post(base + '/debug/reset-learning', input);
      void interrupted.catch(() => {});
      await wait('held');
      const exited = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await exited;
      await assert.rejects(interrupted);
      let calls = 0;
      const script = createChatScript();
      restarted = await openChatApi({
        userId: 'alice',
        port: 0,
        business: f.business,
        model: async (context, signal) => {
          calls++;
          return script(context, signal);
        },
      });
      assert.ok(restarted.address && typeof restarted.address === 'object');
      const newBase = `http://127.0.0.1:${restarted.address.port}/api/v1`;
      const receiptResponse = await fetch(
        newBase + '/debug/reset-learning/requests/' + input.requestId,
      );
      const current = (await fetch(newBase + '/chat').then((r) => r.json())) as any;
      if (stage === 'committed') {
        assert.equal(receiptResponse.status, 200);
        const { data: receipt } = (await receiptResponse.json()) as any;
        assert.equal(current.data.chatId, receipt.chatId);
        assert.notEqual(current.data.chatId, f.chatId);
        assert.deepEqual(current.data.messages, []);
        assert.deepEqual(
          ((await post(newBase + '/debug/reset-learning', input).then((r) => r.json())) as any)
            .data,
          receipt,
        );
      } else {
        assert.equal(receiptResponse.status, 404);
        assert.equal(current.data.chatId, f.chatId);
        assert.ok(current.data.messages.length > 0);
        if (taskId) {
          assert.equal(
            ((await fetch(newBase + '/tasks/' + taskId).then((r) => r.json())) as any).data.reason,
            'server_restarted',
          );
        }
        assert.equal((await post(newBase + '/debug/reset-learning', input)).status, 200);
      }
      assert.equal(calls, 0, 'restart and reset must never replay a model');
      const db = new SqliteDatabase(f.business.config.databasePath);
      try {
        assert.deepEqual(db.connection.prepare('PRAGMA foreign_key_check').all(), []);
      } finally {
        db.close();
      }
      const stale = await post(newBase + '/chat/messages', {
        requestId: randomUUID(),
        expectedChatId: f.chatId,
        text: '旧请求',
      });
      assert.equal(((await stale.json()) as any).error.code, 'stale_chat');
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await new Promise<void>((resolve) => child!.once('exit', () => resolve()));
      }
      await restarted?.close();
      await f.close();
    }
  });
}
