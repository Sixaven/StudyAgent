import { BusinessError } from '../../../src/business/shared/contracts.js';
import { canonical } from '../../../src/business/learning/services/service-support.js';
import type { ChatScope } from '../../../src/business/learning/domain/chat.js';
import type { createChat } from '../../../src/bootstrap/chat/index.js';
import type { SqliteDatabase } from '../../../src/infrastructure/sqlite/connection/database.js';

interface AcceptedRequest {
  fingerprint: string;
  taskId: string;
  messageId: string;
}

/** Demonstration participant only. These tables are NOT the planned API task service. */
export class DemoRequestParticipant {
  constructor(private readonly database: SqliteDatabase) {
    database.connection.exec(`
      CREATE TABLE IF NOT EXISTS demo_requests (
        user_id TEXT NOT NULL, request_id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(user_id,request_id)
      );
      CREATE TABLE IF NOT EXISTS demo_tasks (
        task_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, status TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS demo_active_chat ON demo_tasks(chat_id) WHERE status='active';
    `);
  }

  find(userId: string, requestId: string): AcceptedRequest | null {
    const row = this.database.connection
      .prepare('SELECT data FROM demo_requests WHERE user_id=? AND request_id=?')
      .get(userId, requestId);
    return row ? (JSON.parse(String(row['data'])) as AcceptedRequest) : null;
  }

  busy(chatId: string): boolean {
    return !!this.database.connection
      .prepare("SELECT task_id FROM demo_tasks WHERE chat_id=? AND status='active'")
      .get(chatId);
  }

  register(scope: ChatScope, requestId: string, data: AcceptedRequest, fail = false): void {
    this.database.connection
      .prepare('INSERT INTO demo_requests VALUES(?,?,?)')
      .run(scope.userId, requestId, JSON.stringify(data));
    if (fail) {
      throw new Error('Injected task registration failure');
    }
    this.database.connection
      .prepare("INSERT INTO demo_tasks VALUES(?,?,'active')")
      .run(data.taskId, scope.chatId);
  }

  finish(taskId: string): void {
    this.database.connection
      .prepare("UPDATE demo_tasks SET status='done' WHERE task_id=?")
      .run(taskId);
  }
}

export function acceptDemoMessage(
  app: Pick<ReturnType<typeof createChat>, 'chatTransactions'>,
  input: ChatScope & { requestId: string; taskId: string; text: string },
  fail = false,
) {
  return app.chatTransactions.run(
    (database) => new DemoRequestParticipant(database),
    (work, requests) => {
      const fingerprint = canonical({ chatId: input.chatId, text: input.text });
      const existing = requests.find(input.userId, input.requestId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new BusinessError('conflict', 'Request input changed');
        }
        return existing;
      }
      if (requests.busy(input.chatId)) {
        throw new BusinessError('conflict', 'Chat is busy');
      }
      const message = app.chatTransactions.appendUser(work, {
        userId: input.userId,
        chatId: input.chatId,
        operationId: input.requestId,
        requestId: input.requestId,
        taskId: input.taskId,
        content: input.text,
      });
      const accepted = { fingerprint, messageId: message.id, taskId: input.taskId };
      requests.register(input, input.requestId, accepted, fail);
      return accepted;
    },
  );
}
