import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';
import { spawnSync } from 'node:child_process';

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

test('operations share defaults, environment paths and explicit directory precedence', () => {
  const cwd = resolve('configuration-test');
  const env = {
    STUDY_DATABASE_PATH: 'custom/data.sqlite',
    STUDY_RAW_FILES_PATH: 'custom/archive',
    STUDY_SQLITE_BUSY_TIMEOUT_MS: '1234',
  };
  const fromEnvironment = loadConfig(env, cwd);
  assert.equal(fromEnvironment.databasePath, resolve(cwd, 'custom/data.sqlite'));
  assert.equal(fromEnvironment.rawFilesPath, resolve(cwd, 'custom/archive'));
  const explicit = loadConfig(env, cwd, 'shared');
  assert.equal(explicit.databasePath, resolve(cwd, 'shared/studyagent.sqlite'));
  assert.equal(explicit.rawFilesPath, resolve(cwd, 'shared/raw'));
  assert.equal(explicit.sqliteBusyTimeoutMs, 1234);
  assert.deepEqual(loadConfig({}, cwd, undefined), loadConfig({}, cwd));
  assert.equal(loadConfig({}, cwd).rawFilesPath, resolve(cwd, 'var/raw'));
  assert.throws(() => loadConfig(env, cwd, ''), /directory/);
  assert.throws(() => loadConfig(env, cwd, '  '), /directory/);
});

test('database, topic and ingestion CLI entries honor the same explicit directory', () => {
  const folder = mkdtempSync(join(tmpdir(), 'studyagent-config-cli-'));
  const command = (file: string, args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [`dist/scripts/operations/${file}.js`, ...args, '--dir', folder],
      {
        encoding: 'utf8',
        env: { ...process.env, STUDY_DATABASE_PATH: join(folder, 'must-not-use.sqlite') },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Database:/);
    assert.ok(result.stderr.includes(join(folder, 'studyagent.sqlite')));
    return JSON.parse(result.stdout);
  };
  try {
    command('db-init', []);
    const prepared = command('learning/topics', ['prepare']);
    assert.deepEqual(
      prepared.map((item: { status: string }) => item.status),
      ['created', 'created'],
    );
    assert.deepEqual(
      command('learning/topics', ['prepare']).map((item: { status: string }) => item.status),
      ['unchanged', 'unchanged'],
    );
    const page = command('learning/topics', ['list', '--limit', '1']);
    assert.equal(page.topics[0].id, 'agent-m4-topic');
    assert.equal(
      command('learning/topics', ['list', '--after', page.nextAfterId]).topics[0].id,
      'mcp',
    );
    // Status reads existing records only; no remote requests or model calls.
    const status = command('ingest', ['status', '--run', 'nonexistent']);
    assert.deepEqual(status.items, []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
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
