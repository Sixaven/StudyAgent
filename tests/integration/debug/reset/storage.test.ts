import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chatFixture } from '../../../../scripts/support/langchain/chat-fixture.js';
import { openBusinessSystem } from '../../../../src/bootstrap/business.js';
import { SqliteDatabase } from '../../../../src/infrastructure/sqlite/connection/database.js';

const cleared = [
  'chat_api_requests',
  'chat_api_pointers',
  'chat_api_tasks',
  'chat_message_links',
  'chat_artifact_links',
  'chat_operations',
  'chat_messages',
  'learning_steps',
  'learning_sessions',
  'learning_operations',
  'learning_state_versions',
  'completion_results',
  'topic_mastery',
  'mastery_changes',
  'review_tasks',
  'review_history',
];

test('reset atomically clears user facts, rotates chat and retains replay receipts and shared knowledge', async () => {
  const f = await chatFixture();
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    await f.finished((await f.post('回答：模型调用受控工具，业务保存事实')).data.task.taskId);
    const db = new SqliteDatabase(f.business.config.databasePath);
    try {
      const other = openBusinessSystem(f.business);
      try {
        other.learning.sessions.start({
          userId: 'bob',
          topicId: 'agent-m4-topic',
          originalRequest: '保留其他用户',
          availableMinutes: 20,
          goal: '保留其他用户',
          operationId: randomUUID(),
        });
        let retained: ((userId: string) => void) | undefined;
        other.learning.chatTransactions.run(
          () => ({}),
          (work) => {
            retained = work.maintenance.clearChatUser;
          },
        );
        assert.throws(() => retained!('alice'), /expired/);
      } finally {
        await other.close();
      }
      const bob = db.connection
        .prepare('SELECT data FROM learning_sessions WHERE user_id=?')
        .all('bob');
      db.connection.prepare('INSERT INTO chats (id,user_id) VALUES (?,?)').run('bob-chat', 'bob');
      const knowledge = db.connection
        .prepare('SELECT count(*) AS n FROM knowledge_documents')
        .get();
      const input = { requestId: randomUUID(), expectedChatId: f.chatId };
      const post = (body = input) =>
        fetch(f.base + '/debug/reset-learning', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      const response = await post();
      assert.equal(response.status, 200);
      const { data: receipt } = (await response.json()) as any;
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.previousChatId, f.chatId);
      assert.notEqual(receipt.chatId, f.chatId);
      for (const table of cleared) {
        assert.equal(
          db.connection.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id=?`).get('alice')![
            'n'
          ],
          0,
          table,
        );
      }
      assert.deepEqual(
        {
          ...db.connection
            .prepare('SELECT next_sequence,version FROM chats WHERE user_id=?')
            .get('alice'),
        },
        { next_sequence: 1, version: 0 },
      );
      assert.equal(
        db.connection.prepare('SELECT id FROM chats WHERE user_id=?').get('bob')!['id'],
        'bob-chat',
      );
      assert.deepEqual(
        db.connection.prepare('SELECT count(*) AS n FROM knowledge_documents').get(),
        knowledge,
      );
      assert.deepEqual(db.connection.prepare('PRAGMA foreign_key_check').all(), []);
      const accepted = await f.post('你好');
      assert.equal(accepted.response.status, 202);
      await f.finished(accepted.data.task.taskId);
      assert.deepEqual(((await post().then((r) => r.json())) as any).data, receipt);
      const conflict = await post({ ...input, expectedChatId: receipt.chatId });
      assert.equal(conflict.status, 409);
      assert.equal(((await conflict.json()) as any).error.code, 'request_conflict');
      const query = await fetch(f.base + '/debug/reset-learning/requests/' + input.requestId);
      assert.deepEqual(((await query.json()) as any).data, receipt);
      const latest = (await fetch(f.base + '/debug/learning-context').then((r) => r.json())) as any;
      assert.equal(latest.data.learning, null);
      assert.ok(
        ((await fetch(f.base + '/chat').then((r) => r.json())) as any).data.messages.length > 0,
      );
      const second = await post({ requestId: randomUUID(), expectedChatId: receipt.chatId });
      assert.equal(second.status, 200);
      assert.deepEqual(((await post().then((r) => r.json())) as any).data, receipt);
      assert.equal(
        db.connection
          .prepare('SELECT count(*) AS n FROM debug_reset_receipts WHERE user_id=?')
          .get('alice')!['n'],
        2,
      );
    } finally {
      db.close();
    }
  } finally {
    await f.close();
  }
});

test('receipt failure rolls back all deletes and leaves the original request retryable', async () => {
  const f = await chatFixture();
  try {
    await f.finished((await f.post('学习 Agent')).data.task.taskId);
    const db = new SqliteDatabase(f.business.config.databasePath);
    try {
      const input = { requestId: randomUUID(), expectedChatId: f.chatId };
      const before = db.connection
        .prepare('SELECT data FROM chat_messages ORDER BY sequence')
        .all();
      db.connection.exec(
        "CREATE TRIGGER fail_debug_receipt BEFORE INSERT ON debug_reset_receipts BEGIN SELECT RAISE(ABORT,'injected receipt fault'); END",
      );
      const post = () =>
        fetch(f.base + '/debug/reset-learning', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
      const failed = await post();
      assert.equal(failed.status, 503);
      assert.deepEqual(
        db.connection.prepare('SELECT data FROM chat_messages ORDER BY sequence').all(),
        before,
      );
      assert.equal(
        ((await fetch(f.base + '/chat').then((r) => r.json())) as any).data.chatId,
        f.chatId,
      );
      assert.equal(
        (await fetch(f.base + '/debug/reset-learning/requests/' + input.requestId)).status,
        404,
      );
      assert.deepEqual(db.connection.prepare('PRAGMA foreign_key_check').all(), []);
      db.connection.exec('DROP TRIGGER fail_debug_receipt');
      assert.equal((await post()).status, 200);
    } finally {
      db.close();
    }
  } finally {
    await f.close();
  }
});
