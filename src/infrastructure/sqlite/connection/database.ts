import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Driver access is restricted to infrastructure consumers. */
export class SqliteDatabase {
  readonly connection: DatabaseSync;

  #closed = false;

  #inTransaction = false;

  constructor(path: string, busyTimeoutMs = 5000) {
    if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 60000) {
      throw new Error('Invalid SQLite lock timeout');
    }

    if (path !== ':memory:') {
      mkdirSync(dirname(path), {
        recursive: true,
      });
    }

    this.connection = new DatabaseSync(path);

    try {
      this.connection.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
      this.connection.exec(
        'CREATE VIRTUAL TABLE temp.__fts_probe USING fts5(body); DROP TABLE temp.__fts_probe;',
      );
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  transaction<T>(work: () => T extends PromiseLike<unknown> ? never : T): T {
    if (this.#closed) {
      throw new Error('Database is closed');
    }

    if (this.#inTransaction) {
      throw new Error('Nested transactions are not supported');
    }

    this.connection.exec('BEGIN IMMEDIATE');
    this.#inTransaction = true;

    try {
      const result = work();

      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        'then' in result
      ) {
        throw new Error('Transaction callback must be synchronous');
      }

      this.connection.exec('COMMIT');

      return result;
    } catch (error) {
      try {
        this.connection.exec('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
      }
      throw error;
    } finally {
      this.#inTransaction = false;
    }
  }

  close(): void {
    if (this.#inTransaction) {
      throw new Error('Cannot close during a transaction');
    }

    if (!this.#closed) {
      this.connection.close();
      this.#closed = true;
    }
  }
}
