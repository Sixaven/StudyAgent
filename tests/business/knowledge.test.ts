import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { SqliteKnowledgeStore } from '../../src/infrastructure/sqlite/knowledge/knowledge-store.js';
import { PublishService } from '../../src/business/knowledge/services/publish-service.js';
import { QueryService } from '../../src/business/knowledge/services/query-service.js';
import {
  normalizeDocument,
  type DocumentInput,
} from '../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../src/business/knowledge/processing/chunking.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';
import { LocalArchive } from '../../src/infrastructure/raw-files/local-archive.js';
import type { KnowledgeQuery } from '../../src/business/knowledge/domain/results.js';
import type { RetrievalEvent } from '../../src/business/knowledge/ports/retrieval-events.js';

const inputs = JSON.parse(
  readFileSync(resolve('fixtures/knowledge/documents.json'), 'utf8'),
) as DocumentInput[];
const clock = {
  now: () => utcTimestamp('2026-09-05T12:00:00.000Z'),
};
const publication = (input: DocumentInput) => {
  const document = normalizeDocument(input);

  return {
    document,
    chunks: chunkDocument(document),
  };
};

function setup(path = ':memory:') {
  const db = new SqliteDatabase(path);

  migrate(db);

  const store = new SqliteKnowledgeStore(db);
  const events: RetrievalEvent[] = [];

  return {
    db,
    store,
    events,
    publish: new PublishService(
      store,
      inputs.map((i) => i.sourceId),
    ),
    query: new QueryService(store, clock, {
      emit: (e) => events.push(e),
    }),
  };
}

test('normalization is source-scoped, preserves semantic URL parameters and code whitespace', () => {
  const { stableId: _stable, ...withoutStableId } = inputs[0]!;
  const a = normalizeDocument(withoutStableId);
  const b = normalizeDocument({
    ...inputs[0]!,
    sourceId: 'another',
  });

  assert.notEqual(a.logicalKey, b.logicalKey);

  const d = normalizeDocument({
    ...inputs[0]!,
    url: 'https://example.org/a?version=2&utm_source=test#section',
    body: 'code  \r\n    indent\r\n',
  });

  assert.equal(d.canonicalUrl, 'https://example.org/a?version=2');
  assert.equal(d.body, 'code  \n    indent\n');
  assert.throws(() =>
    normalizeDocument({
      ...inputs[0]!,
      url: 'file:///private',
    }),
  );
});

test('chunk boundaries preserve Unicode offsets, whole code/lists, sentences and section boundaries', () => {
  const code = '```ts\n' + 'const value = "😀";\n'.repeat(20) + '```\n';
  const list = '- item one\n  continuation\n- item two\n';
  const d = normalizeDocument({
    ...inputs[0]!,
    body:
      '# One\n\n😀 Hello world. Another sentence!\n\n' +
      code +
      '\n' +
      list +
      '\n# Two\n\n' +
      'Verylongword'.repeat(25),
  });
  const chunks = chunkDocument(d, 40);
  const points = Array.from(d.body);

  assert.ok(chunks.some((chunk) => chunk.text.includes(code)));
  assert.ok(chunks.some((chunk) => chunk.text.includes(list)));

  for (const chunk of chunks) {
    assert.equal(chunk.text, points.slice(chunk.location.start, chunk.location.end).join(''));
    assert.ok(!(chunk.text.includes('# One') && chunk.text.includes('# Two')));
  }
  assert.equal(
    chunks
      .map((chunk) => chunk.text)
      .join('')
      .replace(/\s/g, ''),
    d.body.replace(/\s/g, ''),
  );
});

test('fixture retrieval: aliases, section hit, diversity, dates, news and explicit absence reasons', () => {
  const app = setup();

  try {
    assert.equal(
      app.query.query({
        requestId: 'empty',
        query: 'mcp',
        intent: 'learning',
      }).status,
      'no_evidence',
    );

    for (const input of inputs) {
      assert.equal(app.publish.publish(publication(input)).status, 'published');
    }

    const cases = JSON.parse(readFileSync(resolve('fixtures/knowledge/queries.json'), 'utf8')) as {
      query: KnowledgeQuery;
      status: string;
      reason?: string;
      minimumDocuments?: number;
      section?: string;
    }[];

    for (const entry of cases) {
      const r = app.query.query(entry.query);

      assert.equal(r.status, entry.status, entry.query.requestId);

      if (entry.reason) {
        assert.equal('reason' in r && r.reason, entry.reason);
      }

      if (entry.minimumDocuments) {
        assert.ok(
          new Set(r.evidence.map((evidenceItem) => evidenceItem.documentVersionId)).size >=
            entry.minimumDocuments,
        );
      }

      if (entry.section) {
        assert.ok(
          r.evidence.some((evidenceItem) =>
            evidenceItem.location.sectionPath.includes(entry.section!),
          ),
        );
      }

      for (const evidenceItem of r.evidence) {
        assert.equal(
          evidenceItem.text,
          Array.from(app.store.getVersion(evidenceItem.documentVersionId)!.body)
            .slice(evidenceItem.location.start, evidenceItem.location.end)
            .join(''),
        );
        assert.ok(
          r.evidence.filter((other) => other.documentVersionId === evidenceItem.documentVersionId)
            .length <= (entry.query.intent === 'news' ? 1 : 2),
        );
      }
    }
    assert.equal(app.events.length, cases.length + 1);
    assert.equal(app.events[1]?.type, 'knowledge.retrieval');

    const punctuation = app.query.query({
      requestId: 'syntax',
      query: '" OR * --',
      intent: 'learning',
    });

    assert.notEqual(punctuation.status, 'unavailable');
    assert.throws(() =>
      app.query.query({
        requestId: 'count',
        query: 'mcp',
        intent: 'learning',
        count: 6,
      }),
    );
    assert.throws(() =>
      app.query.query({
        requestId: 'words',
        query: 'mcp',
        intent: 'learning',
        supplementalTerms: ['a', 'b', 'c', 'd'],
      }),
    );
  } finally {
    app.db.close();
  }
});

test('atomic publication rollback, idempotency, version history and reopened current index', () => {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-m3-'));
  const path = join(directory, 'db.sqlite');
  let app = setup(path);

  try {
    const old = publication(inputs[0]!);

    assert.equal(app.publish.publish(old).status, 'published');
    assert.equal(app.publish.publish(old).status, 'unchanged');

    const next = publication({
      ...inputs[0]!,
      body: old.document.body + '\nuniquerevision marker changes this version.\n',
    });

    app.db.connection.exec(
      "CREATE TRIGGER fail_publish BEFORE UPDATE OF is_current ON knowledge_documents WHEN new.is_current=1 BEGIN SELECT RAISE(ABORT,'injected'); END;",
    );
    assert.equal(app.publish.publish(next).status, 'unavailable');
    assert.equal(app.store.getVersion(next.document.id), null);
    assert.equal(app.store.getCurrentVersion(old.document.logicalKey)?.id, old.document.id);
    assert.equal(
      app.query.query({
        requestId: 'old-live',
        query: 'mcp',
        intent: 'learning',
      }).status,
      'found',
    );
    app.db.connection.exec('DROP TRIGGER fail_publish');
    assert.equal(app.publish.publish(next).status, 'published');
    app.db.close();
    app = setup(path);
    assert.equal(app.store.getVersion(next.document.id)?.previousVersionId, old.document.id);
    assert.equal(app.store.getVersion(old.document.id)?.body, old.document.body);
    assert.deepEqual(app.store.getChunks(old.document.id), old.chunks);

    const r = app.query.query({
      requestId: 'new',
      query: 'mcp',
      intent: 'learning',
      count: 5,
    });

    assert.ok(
      r.evidence.every((evidenceItem) => evidenceItem.documentVersionId === next.document.id),
    );
    assert.equal(
      app.db.connection.prepare('SELECT count(*) n FROM knowledge_documents').get()?.['n'],
      2,
    );
    assert.equal(app.publish.publish(old).status, 'unchanged'); // Content reverting to a known hash reuses the original immutable version.
    assert.equal(app.store.getCurrentVersion(old.document.logicalKey)?.id, old.document.id);
    assert.equal(
      app.query.query({
        requestId: 'revert',
        query: 'uniquerevision',
        intent: 'learning',
      }).status,
      'no_evidence',
    );
  } finally {
    app.db.close();
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  }
});

test('invalid publications cannot expose partial or fabricated evidence; store failure is not no evidence', () => {
  const app = setup();
  const p = publication(inputs[0]!);

  try {
    assert.equal(new PublishService(app.store, []).publish(p).status, 'invalid_input');
    assert.equal(
      app.publish.publish({
        ...p,
        chunks: p.chunks.slice(1),
      }).status,
      'invalid_input',
    );
    assert.equal(
      app.publish.publish({
        ...p,
        document: {
          ...p.document,
          contentHash: 'fake',
        },
      }).status,
      'invalid_input',
    );
    assert.equal(
      app.publish.publish(
        publication({
          ...inputs[0]!,
          body: 'tiny',
        }),
      ).status,
      'invalid_input',
    );
    assert.equal(app.store.countCurrentDocuments(), 0);
    assert.equal(app.publish.publish(p).status, 'published');
    app.db.connection.exec('DROP TABLE knowledge_fts');

    const failure = app.query.query({
      requestId: 'broken-index',
      query: 'mcp',
      intent: 'learning',
    });

    assert.equal(failure.status, 'unavailable');
    assert.equal('reason' in failure && failure.reason, 'index_unavailable');
  } finally {
    app.db.close();
  }
  assert.equal(
    app.query.query({
      requestId: 'closed',
      query: 'mcp',
      intent: 'learning',
    }).status,
    'unavailable',
  );
});

test('raw archive survives reopening, deduplicates complete responses and rejects traversal', () => {
  const directory = mkdtempSync(join(tmpdir(), 'studyagent-archive-'));

  try {
    const archive = new LocalArchive(directory);
    const input = {
      bytes: Buffer.from('raw\u0000response😀'),
      metadata: {
        sourceId: 'fixture-mcp',
        url: inputs[0]!.url,
        fetchedAt: clock.now(),
        contentType: 'text/plain',
      },
    };
    const id = archive.put(input);

    assert.equal(archive.put(input), id);

    const read = new LocalArchive(directory).get(id)!;

    assert.deepEqual(Buffer.from(read.bytes), input.bytes);
    assert.deepEqual(read.metadata, input.metadata);
    assert.equal(readdirSync(directory).length, 1);
    assert.throws(() => archive.get('../secret'));
    assert.equal(archive.get('0'.repeat(64)), null);
  } finally {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  }
});
