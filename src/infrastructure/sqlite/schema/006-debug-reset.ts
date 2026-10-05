import type { Migration } from '../connection/migrations.js';
export const debugResetMigration: Migration = {
  version: 6,
  name: 'debug-reset-receipts',
  sql: `CREATE TABLE debug_reset_receipts (
 user_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
 previous_chat_id TEXT NOT NULL, chat_id TEXT NOT NULL, completed_at TEXT NOT NULL,
 data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(user_id,request_id)
);`,
};
