import type { SqliteDatabase } from '../../connection/database.js';
export class SqliteLearningReset {
  constructor(private readonly database: SqliteDatabase) {}
  prepareReset(): void {
    this.database.connection.exec('PRAGMA defer_foreign_keys=ON');
  }
  clearUser(userId: string): void {
    const tables = [
      'learning_steps',
      'completion_results',
      'review_history',
      'mastery_changes',
      'topic_mastery',
      'learning_operations',
      'learning_state_versions',
      'review_tasks',
      'learning_sessions',
    ];
    for (const table of tables) {
      this.database.connection.prepare('DELETE FROM ' + table + ' WHERE user_id=?').run(userId);
    }
  }
  verifyReset(): void {
    if (this.database.connection.prepare('PRAGMA foreign_key_check').all().length > 0) {
      throw new Error('Reset violates foreign key constraints');
    }
  }
}
