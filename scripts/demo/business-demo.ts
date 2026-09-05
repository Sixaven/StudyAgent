import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadSources } from '../../src/bootstrap/ingestion.js';
import type { AppConfig } from '../../src/bootstrap/config.js';
import { normalizeDocument } from '../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../src/business/knowledge/processing/chunking.js';
import type { SourceDocument } from '../../src/business/knowledge/index.js';

/** Offline is reproducible; live reads real releases. Version updates are always local simulations. */
export async function runBusinessDemo(config: AppConfig, live = false) {
  const source = loadSources().find((s) => s.id === 'openai-agents-python')!;
  let app = openBusinessSystem({
    config,
    sources: [source],
  });
  const userId = 'm5-demo-user';
  const topicId = randomUUID();
  const publish = (document: SourceDocument) =>
    app.management.publish.publish({
      document,
      chunks: chunkDocument(document),
    });

  try {
    if (live) {
      const run = await app.ingestion.run();

      assert.equal(run.sources[0]?.status, 'completed', JSON.stringify(run));
      assert.ok(run.sources[0]!.published > 0, 'Live acceptance requires newly ingested releases');
    } else {
      const document = normalizeDocument({
        sourceId: source.id,
        stableId: 'local-demo-fixture',
        url: 'https://example.org/local-demo',
        title: 'Local fixture: agent learning',
        sourceType: 'official_release',
        publisher: 'Local demo fixture',
        body:
          '# Agent learning fixture\n\n' +
          'This local fixture describes an agent using structured tool results and preserving the original evidence for later learning history. '.repeat(
            3,
          ),
        fetchedAt: new Date().toISOString(),
        publishedAt: new Date().toISOString(),
      });

      assert.equal(publish(document).status, 'published');
    }

    const result = app.knowledge.query.query({
      requestId: randomUUID(),
      query: '',
      intent: 'news',
      count: 1,
    });

    assert.equal(result.status, 'found');

    const evidence = result.evidence[0]!;
    const original = app.management.history.getVersion(evidence.documentVersionId)!;

    assert.equal(
      Array.from(original.body).slice(evidence.location.start, evidence.location.end).join(''),
      evidence.text,
    );

    const learning = app.learning;

    learning.topics.create({
      id: topicId,
      name: 'Milestone 5 learning',
      aliases: [],
      parentId: null,
    });

    const session = learning.sessions.start({
      userId,
      topicId,
      originalRequest: 'Read and review this published source',
      availableMinutes: 20,
      goal: 'Identify the cited source',
      operationId: randomUUID(),
    });
    const input = {
      userId,
      sessionId: session.id,
      sequence: 0,
      content: 'Which source supports this step?',
      kind: 'question' as const,
      assessmentLevel: 1 as const,
      references: [evidence],
    };

    for (const forged of [
      {
        ...evidence,
        text: 'fabricated',
      },
      {
        ...evidence,
        chunkId: 'unknown',
      },
      {
        ...evidence,
        location: {
          ...evidence.location,
          end: evidence.location.end + 1,
        },
      },
    ]) {
      assert.throws(
        () =>
          learning.steps.append({
            ...input,
            operationId: randomUUID(),
            references: [forged],
          }),
        {
          code: 'invalid_input',
        },
      );
    }
    assert.equal(learning.context.getSession(userId, session.id).nextSequence, 0);

    const step = learning.steps.append({
      ...input,
      operationId: randomUUID(),
    });

    learning.steps.submit({
      userId,
      sessionId: session.id,
      stepId: step.id,
      operationId: randomUUID(),
      answer: evidence.originalUrl,
      evaluation: {
        result: 'correct',
        feedback: 'Local structured evaluation: the source URL is identified.',
      },
    });

    const completion = learning.completion.complete({
      userId,
      sessionId: session.id,
      operationId: randomUUID(),
    });
    const before = learning.context.getReferences(userId, session.id, {
      offset: 0,
      limit: 10,
    });

    assert.throws(() =>
      learning.context.getReferences('other-user', session.id, {
        offset: 0,
        limit: 10,
      }),
    );

    const revised = normalizeDocument({
      sourceId: original.sourceId,
      stableId: (JSON.parse(original.logicalKey) as [string, string])[1],
      url: original.canonicalUrl,
      title: original.title,
      sourceType: original.sourceType,
      publisher: original.publisher,
      body:
        original.body +
        '\n\n# Local simulation\n\nmilestonefiveupdatedmarker is a local demonstration of a changed document, not an upstream release update.\n',
      fetchedAt: new Date().toISOString(),
      publishedAt: original.publishedAt,
      tags: original.tags,
    });

    assert.equal(publish(revised).status, 'published');
    assert.equal(publish(revised).status, 'unchanged');

    const updated = app.knowledge.query.query({
      requestId: randomUUID(),
      query: 'milestonefiveupdatedmarker',
      intent: 'learning',
    });

    assert.equal(updated.status, 'found');
    assert.ok(
      updated.evidence.every((evidenceItem) => evidenceItem.documentVersionId === revised.id),
    );

    const current = app.knowledge.query.query({
      requestId: randomUUID(),
      query: '',
      intent: 'news',
      count: 10,
    });

    assert.ok(
      current.evidence.every((evidenceItem) => evidenceItem.documentVersionId !== original.id),
    );
    assert.equal(app.management.history.getVersion(revised.id)?.previousVersionId, original.id);
    await app.close();
    app = openBusinessSystem({
      config,
      sources: [source],
    });
    assert.deepEqual(
      app.learning.context.getReferences(userId, session.id, {
        offset: 0,
        limit: 10,
      }),
      before,
    );
    assert.deepEqual(
      app.learning.completion.complete({
        userId,
        sessionId: session.id,
        operationId: randomUUID(),
      }),
      completion,
    );
    assert.equal(app.management.history.getVersion(original.id)?.body, original.body);
    assert.ok(app.learning.context.getSession(userId, session.id).pendingReview);

    return {
      acceptance: 'passed',
      mode: live ? 'real-release-with-local-version-simulation' : 'offline-fixture',
      database: config.databasePath,
      sessionId: session.id,
      originalVersion: original.id,
      currentVersion: revised.id,
      originalUrl: evidence.originalUrl,
      historicalReferencesUnchangedAfterReopen: true,
      forgedReferencesRejected: true,
      completion,
      references: before,
    };
  } finally {
    await app.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);

  if (args.some((a) => a !== '--live')) {
    throw new Error('Usage: npm run business:demo -- [--live]');
  }

  const folder = mkdtempSync(join(tmpdir(), 'studyagent-business-demo-'));

  console.log(
    JSON.stringify(
      await runBusinessDemo(
        {
          databasePath: join(folder, 'data.sqlite'),
          rawFilesPath: join(folder, 'raw'),
          sqliteBusyTimeoutMs: 5000,
        },
        args.includes('--live'),
      ),
      null,
      2,
    ),
  );
}
