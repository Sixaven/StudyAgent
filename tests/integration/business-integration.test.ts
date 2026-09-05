import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBusinessDemo } from '../../scripts/demo/business-demo.js';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadSources } from '../../src/bootstrap/ingestion.js';
import { IngestionError } from '../../src/business/ingestion/domain/models.js';

test('published evidence, learning settlement and immutable historical references survive restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'studyagent-m5-test-'));
  const result = await runBusinessDemo({
    databasePath: join(folder, 'db.sqlite'),
    rawFilesPath: join(folder, 'raw'),
    sqliteBusyTimeoutMs: 5000,
  });

  assert.equal(result.acceptance, 'passed');
  assert.notEqual(result.originalVersion, result.currentVersion);
});

test('unified in-memory lifecycle shares services and supports idempotent close', async () => {
  const app = openBusinessSystem({
    config: {
      databasePath: ':memory:',
      rawFilesPath: join(tmpdir(), 'studyagent-m5-empty-raw'),
      sqliteBusyTimeoutMs: 5000,
    },
    sources: [],
  });

  assert.equal(
    app.knowledge.query.query({
      requestId: 'empty',
      intent: 'learning',
      query: 'mcp',
    }).status,
    'no_evidence',
  );
  assert.equal((await app.ingestion.run()).sources.length, 0);
  await Promise.all([app.close(), app.close()]);
  await assert.rejects(app.ingestion.run(), /closing/);
  assert.equal(
    app.knowledge.query.query({
      requestId: 'closed',
      intent: 'learning',
      query: 'mcp',
    }).status,
    'unavailable',
  );
});

test('close cancels in-flight ingestion and drains its final storage writes before closing', async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let aborted = false;
  const app = openBusinessSystem({
    config: {
      databasePath: ':memory:',
      rawFilesPath: join(tmpdir(), 'studyagent-m5-cancel-raw'),
      sqliteBusyTimeoutMs: 5000,
    },
    sources: [loadSources().find((source) => source.id === 'openai-agents-python')!],
    http: {
      get: async (_url, _allowed, signal) => {
        entered();

        return new Promise((_resolve, reject) => {
          const cancel = () => {
            aborted = true;
            reject(new IngestionError('cancelled'));
          };

          if (signal?.aborted) {
            cancel();
          } else {
            signal?.addEventListener('abort', cancel, {
              once: true,
            });
          }
        });
      },
    },
  });
  const run = app.ingestion.run();

  await started;
  await app.close();
  assert.equal(aborted, true);
  assert.equal((await run).sources[0]?.reason, 'cancelled');
  await app.close();
});
