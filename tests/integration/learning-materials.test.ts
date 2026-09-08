import { test } from 'node:test';
import { utcTimestamp } from '../../src/business/shared/contracts.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { loadSources } from '../../src/bootstrap/ingestion.js';
import { loadTopicCatalog, prepareTopicCatalog } from '../../src/bootstrap/learning/catalog.js';
import {
  checkCoverage,
  hasCoverageGaps,
  loadCoverage,
  parseCoverage,
} from '../../src/bootstrap/learning/coverage.js';
import {
  sourceRegistry,
  allowsArticle,
} from '../../src/business/ingestion/domain/source-registry.js';
import { IngestionError } from '../../src/business/ingestion/domain/models.js';
import { DocumentPageAdapter } from '../../src/infrastructure/sources/documents/page-adapter.js';
import type { HttpClient } from '../../src/infrastructure/sources/http-client.js';
import { ArticleContentParser } from '../../src/infrastructure/sources/content-parser.js';

const sources = loadSources().filter((source) => source.kind === 'documents');
const entries = loadCoverage(sources);
const simulatedBody =
  '# Offline simulated foundation\n\n' +
  'Agent model tools loop harness context prompt. MCP host client server tools resources prompts. This is synthetic protocol test material, not an official publication. '.repeat(
    4,
  );

async function fixture(
  work: (
    app: ReturnType<typeof openBusinessSystem>,
    setBody: (body: string) => void,
    reopen: () => Promise<ReturnType<typeof openBusinessSystem>>,
  ) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), 'study-materials-test-'));
  const config = loadConfig({}, process.cwd(), directory);
  let body = simulatedBody;
  const http: HttpClient = {
    async get(url, allowed, signal) {
      signal?.throwIfAborted();
      assert.ok(allowed(url));
      assert.equal(allowed(url + '?escape=1'), false);
      return { url, contentType: 'text/markdown', bytes: Buffer.from(body) };
    },
  };
  let app = openBusinessSystem({ config, sources, http, sleeper: async () => {} });
  try {
    await work(
      app,
      (value) => {
        body = value;
      },
      async () => {
        await app.close();
        app = openBusinessSystem({ config, sources, http });
        return app;
      },
    );
  } finally {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function report(app: ReturnType<typeof openBusinessSystem>) {
  return checkCoverage(
    { topics: app.learning.topics, history: app.management.history, query: app.knowledge.query },
    entries,
  );
}

test('foundation ingestion is repeatable, reports coverage gaps separately and survives restart', async () => {
  await fixture(async (app, setBody, reopen) => {
    assert.ok(report(app).every((item) => item.topicStatus === 'missing'));
    const first = await app.ingestion.run();
    assert.ok(first.sources.every((source) => source.published === 1));
    assert.ok(
      report(app).every(
        (item) => item.topicStatus === 'missing' && item.materials[0]?.status === 'published',
      ),
    );
    prepareTopicCatalog(app.learning.topics, loadTopicCatalog());
    const duplicate = prepareTopicCatalog(app.learning.topics, loadTopicCatalog());
    assert.ok(duplicate.every((item) => item.status === 'unchanged'));
    const before = report(app);
    assert.equal(hasCoverageGaps(before), false);
    assert.ok(before.every((entry) => entry.contentReview === 'pending'));
    const evidence = before[0]!.questions[0]!.expectedEvidence[0]!;
    assert.equal(evidence.publishedAt, null);
    const session = app.learning.sessions.start({
      userId: 'test',
      topicId: entries[0]!.topicId,
      operationId: 'start',
      originalRequest: 'Agent',
      availableMinutes: 20,
      goal: 'loop',
    });
    app.learning.steps.append({
      userId: 'test',
      sessionId: session.id,
      operationId: 'step',
      sequence: 0,
      kind: 'explanation',
      content: 'Synthetic explanation',
      references: [evidence],
    });
    const second = await app.ingestion.run();
    assert.ok(second.sources.every((source) => source.skipped === 1 && source.published === 0));
    assert.deepEqual(report(app), before);
    setBody(simulatedBody + '\n\nUpdated body for a new immutable version.');
    const updated = await app.ingestion.run();
    assert.ok(updated.sources.every((source) => source.published === 1));
    assert.notEqual(report(app)[0]!.materials[0]!.versionId, evidence.documentVersionId);
    const restarted = await reopen();
    assert.equal(hasCoverageGaps(report(restarted)), false);
    assert.equal(
      restarted.management.history.getVersion(evidence.documentVersionId)?.id,
      evidence.documentVersionId,
    );
    const step = restarted.learning.context.getSession('test', session.id).currentStep!;
    assert.deepEqual(step.references, [evidence]);
  });
});

test('topic without material, no match and storage failure remain distinct', async () => {
  await fixture(async (app, setBody) => {
    prepareTopicCatalog(app.learning.topics, loadTopicCatalog());
    const empty = report(app);
    assert.equal(empty[0]!.topicStatus, 'configured');
    assert.equal(empty[0]!.materials[0]!.status, 'missing');
    assert.equal(empty[0]!.questions[0]!.reason, 'empty_library');
    setBody('# Unrelated\n\n' + 'Geology minerals sediment weather erosion. '.repeat(8));
    await app.ingestion.run();
    // Metadata can match even when the body is not useful: never auto-approve content.
    assert.equal(report(app)[0]!.contentReview, 'pending');
    const unmatched = checkCoverage(
      { topics: app.learning.topics, history: app.management.history, query: app.knowledge.query },
      [{ ...entries[0]!, questions: [{ ...entries[0]!.questions[0]!, query: 'zzzxylophonium' }] }],
    );
    assert.equal(unmatched[0]!.questions[0]!.reason, 'no_match');
    const unavailable = checkCoverage(
      {
        topics: app.learning.topics,
        history: {
          getCurrentVersion() {
            throw new Error('failure');
          },
        },
        query: {
          query() {
            return {
              status: 'unavailable',
              reason: 'index_unavailable',
              evidence: [],
              terms: [],
              filter: {},
              strategyVersion: 'test',
            };
          },
        },
      },
      entries,
    );
    assert.equal(unavailable[0]!.materials[0]!.status, 'unavailable');
    assert.equal(unavailable[0]!.questions[0]!.reason, 'index_unavailable');
    assert.equal(hasCoverageGaps(unavailable), true);
  });
});

test('found evidence from the wrong material is not counted as foundation coverage', async () => {
  await fixture(async (app) => {
    prepareTopicCatalog(app.learning.topics, loadTopicCatalog());
    await app.ingestion.run();
    const original = report(app);
    const wrong = original[1]!.questions[0]!.expectedEvidence;
    const output = checkCoverage(
      {
        topics: app.learning.topics,
        history: app.management.history,
        query: {
          query() {
            return {
              status: 'found',
              evidence: [wrong[0]!],
              terms: [],
              filter: {},
              strategyVersion: 'test',
            };
          },
        },
      },
      [entries[0]!],
    );
    assert.equal(output[0]!.questions[0]!.status, 'evidence_outside_scope');
  });
});

test('page configuration enforces an explicit HTTPS allowlist and frozen entries', () => {
  const source = sources[0]!;
  assert.ok(Object.isFrozen(source.pages![0]));
  for (const url of [
    'http://docs.langchain.com/page',
    'https://evil.example/page',
    source.pages![0]!.url + '#fragment',
  ]) {
    assert.throws(() => sourceRegistry([{ ...source, pages: [{ ...source.pages![0], url }] }]));
  }
  assert.throws(() => sourceRegistry([{ ...source, pages: [source.pages![0], source.pages![0]] }]));
  assert.throws(() => sourceRegistry([{ ...source, pages: [] }]));
  assert.equal(allowsArticle(source, source.pages![0]!.url + '?extra=1'), false);
  assert.throws(() =>
    parseCoverage(
      [{ ...entries[0], materials: [{ sourceId: source.id, stableId: 'missing' }] }],
      sources,
    ),
  );
  assert.throws(() => parseCoverage([entries[0], entries[0]], sources));
});

test('page adapter paginates without dates, rejects bad cursors and does not follow sibling redirects', async () => {
  const source = sourceRegistry([
    {
      ...sources[0],
      articlePattern: '^https://docs\\.langchain\\.com/test/[0-9]+$',
      pages: Array.from({ length: 51 }, (_, index) => ({
        stableId: String(index),
        title: 'Synthetic page',
        url: `https://docs.langchain.com/test/${index}`,
      })),
    },
  ])[0]!;
  const adapter = new DocumentPageAdapter({
    async get(url, allowed) {
      assert.equal(allowed(source.pages![1]!.url), false);
      return {
        url: source.pages![1]!.url,
        contentType: 'text/plain',
        bytes: Buffer.from(simulatedBody),
      };
    },
  });
  const page = await adapter.discover(source, null, '2099-01-01');
  assert.equal(page.candidates.length, 50);
  assert.equal(page.candidates[0]!.publishedAt, null);
  assert.equal(
    (await adapter.discover(source, page.nextCursor, '2099-01-01')).candidates.length,
    1,
  );
  await assert.rejects(adapter.discover(source, 'invalid', '2099-01-01'));
  await assert.rejects(adapter.fetch(source, page.candidates[0]!), /source_not_allowed/);
  await assert.rejects(adapter.discover(source, null, '', AbortSignal.abort()));
});

test('HTML extraction excludes navigation and preserves article text', () => {
  const body = new ArticleContentParser().parse({
    bytes: Buffer.from(
      '<nav>not course content</nav><main><h1>MCP</h1><p>Host client server</p></main>',
    ),
    metadata: {
      sourceId: 'test',
      url: 'https://example.org',
      fetchedAt: utcTimestamp('2026-09-09T00:00:00.000Z'),
      contentType: 'text/html',
    },
  });
  assert.match(body, /Host client server/);
  assert.doesNotMatch(body, /not course/);
});

test('failed page fetch can be retried and cancellation does not publish', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-materials-retry-'));
  let fail = true;
  const app = openBusinessSystem({
    config: loadConfig({}, process.cwd(), directory),
    sources: [sources[0]!],
    sleeper: async () => {},
    http: {
      async get(url) {
        if (fail) {
          throw new IngestionError('network_error', true);
        }
        return { url, bytes: Buffer.from(simulatedBody), contentType: 'text/plain' };
      },
    },
  });
  try {
    assert.equal((await app.ingestion.run()).sources[0]!.status, 'failed');
    fail = false;
    assert.equal(
      (
        await app.ingestion.run({
          sourceId: sources[0]!.id,
          itemKey: sources[0]!.pages![0]!.stableId,
          retryFailed: true,
        })
      ).sources[0]!.published,
      1,
    );
    assert.equal((await app.ingestion.run({ signal: AbortSignal.abort() })).sources.length, 0);
  } finally {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
