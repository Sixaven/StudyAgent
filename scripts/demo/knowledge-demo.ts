import { readFileSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import {
  normalizeDocument,
  type DocumentInput,
} from '../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../src/business/knowledge/processing/chunking.js';
import { createKnowledge } from '../../src/bootstrap/knowledge.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';
import type { KnowledgeQuery } from '../../src/business/knowledge/domain/results.js';

const fixtures = JSON.parse(
  readFileSync(resolve('fixtures/knowledge/documents.json'), 'utf8'),
) as DocumentInput[];
const queries = JSON.parse(readFileSync(resolve('fixtures/knowledge/queries.json'), 'utf8')) as {
  name: string;
  query: KnowledgeQuery;
  status: string;
}[];
// Fresh isolated storage per run: never inserts synthetic material into the user's library.
const directory = mkdtempSync(join(tmpdir(), 'studyagent-knowledge-demo-'));
const config = {
  databasePath: join(directory, 'demo.sqlite'),
  rawFilesPath: join(directory, 'raw'),
  sqliteBusyTimeoutMs: 5000,
};
const options = {
  clock: {
    now: () => utcTimestamp('2026-09-05T12:00:00.000Z'),
  },
};
let app = createKnowledge(
  config,
  fixtures.map((f) => f.sourceId),
  options,
);

try {
  for (const input of fixtures) {
    const rawArchiveId = app.archive.put({
      bytes: Buffer.from(input.body),
      metadata: {
        sourceId: input.sourceId,
        url: input.url,
        fetchedAt: utcTimestamp(input.fetchedAt),
        contentType: 'text/markdown',
      },
    });
    const document = normalizeDocument({
      ...input,
      rawArchiveId,
    });
    const publication = {
      document,
      chunks: chunkDocument(document),
    };

    assert.equal(app.publish.publish(publication).status, 'published');
    assert.equal(app.publish.publish(publication).status, 'unchanged');
  }

  for (const entry of queries) {
    const result = app.query.query(entry.query);

    assert.equal(result.status, entry.status, entry.name);
    console.log(
      JSON.stringify({
        name: entry.name,
        ...result,
      }),
    );
  }

  const old = normalizeDocument(fixtures[0]!);
  const updated = normalizeDocument({
    ...fixtures[0]!,
    body: `${old.body}\nNewversionmarker is an additional synthetic revision.\n`,
  });

  assert.equal(
    app.publish.publish({
      document: updated,
      chunks: chunkDocument(updated),
    }).status,
    'published',
  );
  app.close();
  app = createKnowledge(
    config,
    fixtures.map((f) => f.sourceId),
    options,
  );
  assert.equal(app.history.getVersion(old.id)?.body, old.body);
  assert.equal(app.history.getVersion(updated.id)?.previousVersionId, old.id);

  const current = app.query.query({
    requestId: 'updated',
    query: 'Newversionmarker',
    intent: 'learning',
  });

  assert.equal(current.status, 'found');
  assert.equal(current.evidence[0]?.documentVersionId, updated.id);
  console.log(
    JSON.stringify({
      acceptance: 'passed',
      fixtureNotice: 'Synthetic data, not official evidence',
      previousVersion: old.id,
      currentVersion: updated.id,
      storage: directory,
    }),
  );
} finally {
  app.close();
}
