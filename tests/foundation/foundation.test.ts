import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';

test('configuration and canonical UTC boundaries', () => {
  assert.equal(
    loadConfig({}, '/project').databasePath,
    resolve('/project', 'var/studyagent.sqlite'),
  );
  assert.equal(
    loadConfig({
      STUDY_DATABASE_PATH: ':memory:',
    }).databasePath,
    ':memory:',
  );

  for (const value of ['-1', 'NaN', '1.5', '60001', '']) {
    assert.throws(() =>
      loadConfig({
        STUDY_SQLITE_BUSY_TIMEOUT_MS: value,
      }),
    );
  }
  assert.throws(() =>
    loadConfig({
      STUDY_DATABASE_PATH: ' ',
    }),
  );
  assert.equal(utcTimestamp('2026-09-05T00:00:00.000Z'), '2026-09-05T00:00:00.000Z');

  for (const value of ['bad', '2026-02-30T00:00:00.000Z', '2026-09-05']) {
    assert.throws(() => utcTimestamp(value));
  }
});

test('FTS, foreign keys, transaction rollback and lifecycle', () => {
  const db = new SqliteDatabase(':memory:');

  try {
    db.connection.exec(
      'CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER REFERENCES parent(id)); CREATE VIRTUAL TABLE search USING fts5(body);',
    );
    assert.throws(() => db.connection.exec('INSERT INTO child VALUES(99)'));
    db.transaction(() => {
      db.connection.exec(
        "INSERT INTO parent VALUES(1); INSERT INTO search VALUES('agent context');",
      );
    });
    assert.equal(
      db.connection.prepare("SELECT count(*) AS n FROM search WHERE search MATCH 'agent'").get()?.[
        'n'
      ],
      1,
    );
    assert.throws(() =>
      db.transaction(() => {
        db.connection.exec('INSERT INTO parent VALUES(2)');
        throw new Error('failure');
      }),
    );
    assert.equal(db.connection.prepare('SELECT count(*) AS n FROM parent').get()?.['n'], 1);
    assert.throws(() => db.transaction(() => db.transaction(() => 1)), /Nested/);
    assert.throws(() => db.transaction(() => db.close()), /during a transaction/);
    assert.equal(
      db.transaction(() => 42),
      42,
    );

    // Runtime protection for JavaScript callers that bypass the type contract.
    const unsafeTransaction = db.transaction.bind(db) as (work: () => unknown) => unknown;

    assert.throws(() => unsafeTransaction(() => Promise.resolve(1)), /synchronous/);
    assert.equal(
      db.transaction(() => 7),
      7,
    );
  } finally {
    db.close();
    db.close();
  }
  assert.throws(() => db.transaction(() => 1), /closed/);
});

test('ordered migrations survive reopen, replay once, reject drift, and roll back a failed batch', () => {
  const folder = mkdtempSync(join(tmpdir(), 'studyagent-m1-'));
  const path = join(folder, 'db.sqlite');
  const first = {
    version: 1,
    name: 'first',
    sql: 'CREATE TABLE sample(id INTEGER PRIMARY KEY);',
  };
  const second = {
    version: 2,
    name: 'second',
    sql: 'INSERT INTO sample VALUES(1);',
  };
  let db = new SqliteDatabase(path);

  try {
    assert.deepEqual(migrate(db, [second, first]), [1, 2]);
    db.close();
    db = new SqliteDatabase(path);
    assert.deepEqual(migrate(db, [first, second]), []);
    assert.equal(db.connection.prepare('SELECT count(*) AS n FROM sample').get()?.['n'], 1);
    assert.throws(() => migrate(db, [first, first]), /duplicate/);
    assert.throws(
      () =>
        migrate(db, [
          {
            ...first,
            sql: 'SELECT 1;',
          },
          second,
        ]),
      /history differs/,
    );
    assert.throws(() => migrate(db, [first]), /history differs/);
    assert.throws(() =>
      migrate(db, [
        first,
        second,
        {
          version: 3,
          name: 'third',
          sql: 'CREATE TABLE should_rollback(id INTEGER);',
        },
        {
          version: 4,
          name: 'bad',
          sql: 'INSERT INTO absent VALUES(1);',
        },
      ]),
    );
    assert.equal(
      db.connection.prepare("SELECT name FROM sqlite_master WHERE name='should_rollback'").get(),
      undefined,
    );
    assert.equal(
      db.connection.prepare('SELECT count(*) AS n FROM schema_migrations').get()?.['n'],
      2,
    );
    assert.deepEqual(
      migrate(db, [
        first,
        second,
        {
          version: 3,
          name: 'fixed',
          sql: 'INSERT INTO sample VALUES(2);',
        },
      ]),
      [3],
    );
  } finally {
    db.close();
    rmSync(folder, {
      recursive: true,
      force: true,
    });
  }
});
