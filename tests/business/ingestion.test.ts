import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIngestion,
  loadSources,
  loadIngestionSettings,
} from '../../src/bootstrap/ingestion.js';
import { createKnowledge } from '../../src/bootstrap/knowledge.js';
import {
  sourceRegistry,
  allowsArticle,
} from '../../src/business/ingestion/domain/source-registry.js';
import { IngestionError, type SourceConfig } from '../../src/business/ingestion/domain/models.js';
import { withRetry } from '../../src/business/ingestion/policies/retry-policy.js';
import { utcTimestamp } from '../../src/business/shared/contracts.js';
import { ArticleContentParser } from '../../src/infrastructure/sources/content-parser.js';
import { FeedAdapter } from '../../src/infrastructure/sources/feed-adapter.js';
import { GithubReleaseAdapter } from '../../src/infrastructure/sources/github-release-adapter.js';
import {
  SafeHttpClient,
  isPublicAddress,
  type HttpClient,
} from '../../src/infrastructure/sources/http-client.js';
import { IngestionScheduler } from '../../src/infrastructure/scheduling/ingestion-scheduler.js';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { SqliteIngestionStore } from '../../src/infrastructure/sqlite/ingestion/ingestion-store.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';

const now = '2026-09-05T00:00:00.000Z';
const clock = {
  now: () => utcTimestamp(now),
};
const body =
  '# Agent runtime\n\n' +
  'Agent tools use deterministic execution and persistent state for reliable engineering. '.repeat(
    4,
  );
const sources = loadSources();
const mcp = sources[0]!;
const agent = sources[1]!;
const blog = sources[2]!;
const release = (source: SourceConfig, id = 1, content = body) => ({
  id,
  name: 'Agent SDK release',
  tag_name: `v${id}`,
  html_url: source.entryUrl.replace('api.github.com/repos', 'github.com') + `/tag/v${id}`,
  published_at: now,
  draft: false,
  prerelease: false,
  body: content,
});

function mockHttp(
  route: (url: string) =>
    | {
        body: string;
        type?: string;
      }
    | Promise<{
        body: string;
        type?: string;
      }>,
): HttpClient {
  return {
    async get(url, allowed, signal) {
      if (signal?.aborted) {
        throw new IngestionError('cancelled');
      }

      assert.ok(allowed(url));

      const r = await route(url);

      return {
        url,
        bytes: Buffer.from(r.body),
        contentType: r.type ?? 'application/json',
      };
    },
  };
}

function temporary() {
  const folder = mkdtempSync(join(tmpdir(), 'studyagent-m4-'));

  return {
    folder,
    config: {
      databasePath: join(folder, 'data.sqlite'),
      rawFilesPath: join(folder, 'raw'),
      sqliteBusyTimeoutMs: 5000,
    },
    dispose: () =>
      rmSync(folder, {
        recursive: true,
        force: true,
      }),
  };
}

test('source configuration and HTTP boundaries reject scope escape and private addresses', async () => {
  assert.equal(sources.filter((source) => source.kind !== 'documents').length, 3);
  assert.throws(() => sourceRegistry([mcp, mcp]));
  assert.throws(() =>
    sourceRegistry([
      {
        ...mcp,
        intervalMs: 0,
      },
    ]),
  );
  assert.throws(() =>
    sourceRegistry([
      {
        ...mcp,
        entryUrl: 'http://localhost',
      },
    ]),
  );
  assert.equal(allowsArticle(blog, 'https://huggingface.co/blog/community/agent'), false);
  assert.equal(allowsArticle(blog, 'https://huggingface.co/blog/agent?redirect=evil'), false);

  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
  ]) {
    assert.equal(isPublicAddress(ip), false);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  await assert.rejects(
    new SafeHttpClient().get('https://127.0.0.1/', () => true),
    /address_not_allowed/,
  );
  await assert.rejects(
    new SafeHttpClient().get('https://example.org/', () => false),
    /url_not_allowed/,
  );
  assert.throws(() =>
    loadIngestionSettings({
      STUDY_INGEST_TIMEOUT_MS: '-1',
    }),
  );
});

test('RSS, Atom snapshots and article extraction preserve complete code and skip unknown dates', async () => {
  let xml =
    '<rss><channel>' +
    Array.from(
      {
        length: 51,
      },
      (_, i) =>
        `<item><guid>${i}</guid><title>Agent ${i}</title><link>https://huggingface.co/blog/agent-${i}</link><pubDate>${now}</pubDate></item>`,
    ).join('') +
    '<item><title>Agent unknown</title><link>https://huggingface.co/blog/unknown</link></item></channel></rss>';
  const adapter = new FeedAdapter(
    mockHttp(() => ({
      body: xml,
      type: 'application/xml',
    })),
  );
  const first = await adapter.discover(blog, null, now);

  assert.equal(first.candidates.length, 50);
  assert.ok(first.nextCursor);
  xml = '<broken';

  const second = await adapter.discover(blog, first.nextCursor, now);

  assert.equal(second.candidates[0]?.stableId, '50');
  assert.equal(second.nextCursor, null);
  await assert.rejects(adapter.discover(blog, null, now), /parse_error/);
  xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>atom-1</id><title>Agent</title><link rel="alternate" href="https://huggingface.co/blog/agent"/><updated>${now}</updated></entry></feed>`;
  assert.equal((await adapter.discover(blog, null, now)).candidates[0]?.stableId, 'atom-1');

  const parser = new ArticleContentParser();
  const markdown = parser.parse({
    bytes: Buffer.from(
      '<html><nav>NOISE</nav><article><h2>Agent</h2><p>Context</p><pre><code>const x = 1;\n  next();</code></pre><ul><li>One</li><li>Two</li></ul></article></html>',
    ),
    metadata: {
      sourceId: blog.id,
      url: blog.entryUrl,
      fetchedAt: utcTimestamp(now),
      contentType: 'text/html',
    },
  });

  assert.match(markdown, /## Agent/);
  assert.match(markdown, /const x = 1;\n  next\(\);/);
  assert.match(markdown, /```/);
  assert.doesNotMatch(markdown, /NOISE/);
});

test('RSS pipeline applies topic scope and binds real heading anchors to searchable evidence', async () => {
  const temp = temporary();
  const http = mockHttp((url) =>
    url === blog.entryUrl
      ? {
          type: 'application/xml',
          body: `<rss><channel><item><guid>good</guid><title>Agent evidence</title><link>https://huggingface.co/blog/agent-evidence</link><pubDate>${now}</pubDate></item><item><guid>other</guid><title>Pragmatic artwork</title><link>https://huggingface.co/blog/artwork</link><pubDate>${now}</pubDate></item></channel></rss>`,
        }
      : {
          type: 'text/html',
          body: `<article><h2 id="evidence">Agent evidence</h2><p>${body}</p></article>`,
        },
  );
  const app = createIngestion(temp.config, [blog], {
    http,
    clock,
  });

  try {
    const result = await app.service.run();

    assert.equal(result.sources[0]?.published, 1);
    assert.equal(result.sources[0]?.skipped, 1);
    assert.equal(app.store.queue(blog.id, 'other')[0]?.reason, 'outside_topic_scope');

    const knowledge = createKnowledge(temp.config, [blog.id]);

    try {
      const q = knowledge.query.query({
        requestId: 'rss',
        query: 'Agent',
        intent: 'learning',
      });

      assert.equal(q.status, 'found');
      assert.equal(q.evidence[0]?.location.anchor, 'evidence');
    } finally {
      knowledge.close();
    }
  } finally {
    app.close();
    temp.dispose();
  }
});

test('GitHub pagination excludes drafts/prereleases and validates fetched identity', async () => {
  const rows = Array.from(
    {
      length: 50,
    },
    (_, i) => release(mcp, i + 1),
  );
  const adapter = new GithubReleaseAdapter(
    mockHttp((url) => ({
      body: JSON.stringify(
        url.includes('?')
          ? [
              {
                ...rows[0],
                draft: true,
              },
              {
                ...rows[1],
                prerelease: true,
              },
              ...rows.slice(2),
            ]
          : release(mcp, 999),
      ),
    })),
  );
  const page = await adapter.discover(mcp, null, now);

  assert.equal(page.nextCursor, '2');
  assert.equal(page.candidates.length, 48);
  await assert.rejects(adapter.fetch(mcp, page.candidates[0]!), /invalid_release/);
});

test('bounded retry follows Retry-After and never retries permanent errors', async () => {
  const delays: number[] = [];
  let calls = 0;
  let retries = 0;

  assert.equal(
    await withRetry(
      async () => {
        if (++calls < 3) {
          throw new IngestionError('http_503', true);
        }

        return 7;
      },
      () => retries++,
      undefined,
      async (ms) => {
        delays.push(ms);
      },
    ),
    7,
  );
  assert.deepEqual(delays, [1000, 3000]);
  assert.equal(retries, 2);
  calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw new IngestionError('parse_error');
      },
      () => assert.fail(),
    ),
    /parse_error/,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    withRetry(
      async () => {
        throw new IngestionError('http_429', true, 120000);
      },
      () => assert.fail(),
    ),
    /http_429/,
  );
});

test('real SQLite pipeline publishes, replays, updates versions and retries isolated failures after reopen', async () => {
  const temp = temporary();
  let content = body;
  let broken = true;
  const http = mockHttp((url) => {
    if (url.startsWith(agent.entryUrl) && broken) {
      throw new IngestionError('http_401');
    }

    const source = url.startsWith(mcp.entryUrl) ? mcp : agent;

    return {
      body: JSON.stringify(
        url.includes('?') ? [release(source, 1, content)] : release(source, 1, content),
      ),
    };
  });
  let app = createIngestion(temp.config, [agent, mcp], {
    http,
    clock,
  });

  try {
    const first = await app.service.run();

    assert.equal(first.sources[0]?.status, 'failed');
    assert.equal(first.sources[1]?.published, 1);
    assert.deepEqual(app.store.getRun(first.runId), first);

    const before = app.store.queue(mcp.id, '1')[0]!;

    assert.ok(before.archiveId);
    assert.ok(before.versionId);

    const repeat = await app.service.run({
      sourceId: mcp.id,
    });

    assert.equal(repeat.sources[0]?.skipped, 1);
    content += '\n\nNew agent capability.';
    assert.equal(
      (
        await app.service.run({
          sourceId: mcp.id,
        })
      ).sources[0]?.published,
      1,
    );
    app.close();
    app = createIngestion(temp.config, [agent, mcp], {
      http,
      clock,
    });

    const knowledge = createKnowledge(temp.config, [mcp.id, agent.id]);

    try {
      assert.equal(knowledge.history.getVersion(before.versionId!)?.body, body);
      assert.ok(knowledge.archive.get(before.archiveId!));
      assert.notEqual(app.store.queue(mcp.id, '1')[0]?.versionId, before.versionId);
      assert.equal(
        knowledge.query.query({
          requestId: 'm4',
          query: 'Agent',
          intent: 'learning',
        }).status,
        'found',
      );
    } finally {
      knowledge.close();
    }
    broken = false;
    assert.equal(
      (
        await app.service.run({
          sourceId: agent.id,
          retryFailed: true,
        })
      ).sources[0]?.published,
      1,
    );
  } finally {
    app.close();
    temp.dispose();
  }
});

test('item failures keep raw archive, rerun targets only saved item, short text is skipped', async () => {
  const temp = temporary();
  let invalid = true;
  const http = mockHttp((url) => ({
    body: JSON.stringify(
      url.includes('?')
        ? [release(mcp)]
        : {
            ...release(mcp),
            body: invalid ? null : body,
          },
    ),
  }));
  const app = createIngestion(temp.config, [mcp], {
    http,
    clock,
  });

  try {
    const first = await app.service.run();

    assert.equal(first.sources[0]?.failed, 1);
    assert.equal(app.store.runItems(first.runId)[0]?.key, '1');

    const failed = app.store.queue(mcp.id, '1')[0]!;

    assert.equal(failed.stage, 'parse');
    assert.ok(failed.archiveId);
    invalid = false;
    assert.equal(
      (
        await app.service.run({
          sourceId: mcp.id,
          itemKey: '1',
        })
      ).sources[0]?.published,
      1,
    );
    await assert.rejects(
      app.service.run({
        sourceId: mcp.id,
        itemKey: 'missing',
      }),
      /item_not_found/,
    );

    const short = createIngestion(
      {
        ...temp.config,
        databasePath: join(temp.folder, 'short.sqlite'),
      },
      [mcp],
      {
        clock,
        http: mockHttp((url) => ({
          body: JSON.stringify(url.includes('?') ? [release(mcp)] : release(mcp, 1, 'short')),
        })),
      },
    );

    try {
      assert.equal((await short.service.run()).sources[0]?.skipped, 1);
      assert.equal(short.store.queue(mcp.id, '1')[0]?.reason, 'too_short');
    } finally {
      short.close();
    }
  } finally {
    app.close();
    temp.dispose();
  }
});

test('durable discovery resumes queued work and rate limiting survives restart without premature retry', async () => {
  const temp = temporary();
  let current = now;
  let limited = true;
  let calls = 0;
  const http = mockHttp((url) => {
    calls++;

    if (!url.includes('?') && limited) {
      throw new IngestionError('http_429', true, 120000);
    }

    return {
      body: JSON.stringify(url.includes('?') ? [release(mcp)] : release(mcp)),
    };
  });
  const testClock = {
    now: () => utcTimestamp(current),
  };
  let app = createIngestion(temp.config, [mcp], {
    http,
    clock: testClock,
  });

  try {
    assert.equal((await app.service.run()).sources[0]?.status, 'deferred');
    assert.equal(app.store.queue(mcp.id)[0]?.status, 'pending');
    app.close();
    app = createIngestion(temp.config, [mcp], {
      http,
      clock: testClock,
    });

    const count = calls;

    assert.equal((await app.service.run()).sources[0]?.status, 'deferred');
    assert.equal(calls, count);
    current = '2026-09-05T00:03:00.000Z';
    limited = false;
    assert.equal((await app.service.run()).sources[0]?.published, 1);
  } finally {
    app.close();
    temp.dispose();
  }
});

test('discovery cursor and queued records roll back together', () => {
  const db = new SqliteDatabase(':memory:');

  try {
    migrate(db);

    const store = new SqliteIngestionStore(db);

    store.startRun('run', now);
    db.connection.exec(
      "CREATE TRIGGER deny_cursor BEFORE INSERT ON ingestion_sources BEGIN SELECT RAISE(ABORT,'injected'); END;",
    );
    assert.throws(() =>
      store.discovered(
        'run',
        mcp.id,
        [
          {
            stableId: '1',
            title: 'Agent',
            url: release(mcp).html_url,
            publishedAt: now,
            summary: '',
          },
        ],
        {
          cursor: '2',
          windowStart: now,
          nextRunAt: null,
        },
      ),
    );
    assert.equal(store.queue(mcp.id).length, 0);
    assert.equal(store.state(mcp.id).cursor, null);
  } finally {
    db.close();
  }
});

test('scheduler and manual overlap do not execute a source twice; stop drains active work', async () => {
  const temp = temporary();
  let resolve!: () => void;
  let count = 0;
  const gate = new Promise<void>((r) => {
    resolve = r;
  });
  const http = mockHttp(async () => {
    count++;
    await gate;

    return {
      body: '[]',
    };
  });
  const app = createIngestion(temp.config, [mcp], {
    http,
    clock,
  });
  const scheduler = new IngestionScheduler(app.service, () => undefined);

  try {
    const first = scheduler.tick();
    const second = scheduler.tick();

    assert.equal((await app.service.run()).sources[0]?.status, 'busy');
    assert.equal(count, 1);
    resolve();
    await Promise.all([first, second]);
    await scheduler.stop();
    assert.equal(
      (
        await app.service.run({
          dueOnly: true,
        })
      ).sources.length,
      0,
    );
  } finally {
    resolve();
    await scheduler.stop();
    app.close();
    temp.dispose();
  }
});
