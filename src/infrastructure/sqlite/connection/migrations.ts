import { debugResetMigration } from '../schema/006-debug-reset.js';
import { createHash } from 'node:crypto';
import type { SqliteDatabase } from './database.js';
import { learningMigration } from '../schema/001-learning.js';
import { knowledgeMigration } from '../schema/002-knowledge.js';
import { ingestionMigration } from '../schema/003-ingestion.js';
import { chatMigration } from '../schema/004-chat.js';
import { chatApiMigration } from '../schema/005-chat-api.js';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** Business table migrations are added by Milestones 2–4. */
export const migrations: readonly Migration[] = [
  learningMigration,
  knowledgeMigration,
  ingestionMigration,
  chatMigration,
  chatApiMigration,
  debugResetMigration,
];

export function migrate(
  database: SqliteDatabase,
  definitions: readonly Migration[] = migrations,
): readonly number[] {
  const ordered = [...definitions].sort((a, b) => a.version - b.version);

  if (
    ordered.some(
      (m, i) =>
        !Number.isSafeInteger(m.version) ||
        m.version <= 0 ||
        !m.name.trim() ||
        !m.sql.trim() ||
        ordered[i - 1]?.version === m.version,
    )
  ) {
    throw new Error('Invalid or duplicate migration definition');
  }

  return database.transaction(() => {
    const db = database.connection;

    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)',
    );

    const applied = db
      .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
      .all();
    const checksum = (m: Migration) => createHash('sha256').update(m.sql).digest('hex');

    for (const [i, row] of applied.entries()) {
      const definition = ordered[i];

      if (
        !definition ||
        row['version'] !== definition.version ||
        row['name'] !== definition.name ||
        row['checksum'] !== checksum(definition)
      ) {
        throw new Error('Migration history differs from definitions; refusing to continue');
      }
    }

    const completed: number[] = [];

    for (const m of ordered.slice(applied.length)) {
      db.exec(m.sql);
      db.prepare(
        'INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
      ).run(m.version, m.name, checksum(m), new Date().toISOString());
      completed.push(m.version);
    }

    return completed;
  });
}
