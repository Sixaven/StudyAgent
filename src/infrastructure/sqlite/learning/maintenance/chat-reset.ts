import type { SqliteDatabase } from '../../connection/database.js';
export class SqliteChatReset {
  constructor(private readonly database: SqliteDatabase) {}
  clearUser(userId: string): void {
    for (const table of [
      'chat_message_links',
      'chat_artifact_links',
      'chat_operations',
      'chat_messages',
      'chats',
    ]) {
      this.database.connection.prepare('DELETE FROM ' + table + ' WHERE user_id=?').run(userId);
    }
  }
}
