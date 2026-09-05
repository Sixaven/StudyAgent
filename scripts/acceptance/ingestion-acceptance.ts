import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIngestion, loadSources } from '../../src/bootstrap/ingestion.js';
import { createKnowledge } from '../../src/bootstrap/knowledge.js';

const folder = mkdtempSync(join(tmpdir(), 'studyagent-ingestion-live-'));
const config = {
  databasePath: join(folder, 'data.sqlite'),
  rawFilesPath: join(folder, 'raw'),
  sqliteBusyTimeoutMs: 5000,
};
const source = loadSources().find((s) => s.id === 'openai-agents-python')!;
const app = createIngestion(config, [source]);

try {
  const first = await app.service.run();

  assert.equal(first.sources[0]?.status, 'completed');
  assert.ok(
    first.sources[0]!.published > 0,
    'Live acceptance requires recent published release evidence',
  );

  const items = app.store.runItems(first.runId).filter((i) => i.status === 'published');
  const replays = [];

  for (const item of items) {
    const replay = await app.service.run({
      sourceId: source.id,
      itemKey: item.key,
    });

    assert.equal(replay.sources[0]?.status, 'completed');
    assert.equal(replay.sources[0]?.published, 0);
    assert.equal(replay.sources[0]?.skipped, 1);
    replays.push(replay);
  }
  app.close();

  const knowledge = createKnowledge(config, [source.id]);

  try {
    const query = knowledge.query.query({
      requestId: 'm4-live',
      intent: 'news',
      query: '',
      count: 10,
    });

    assert.equal(query.status, 'found');

    for (const item of items) {
      assert.ok(item.archiveId);
      assert.ok(knowledge.archive.get(item.archiveId!));
      assert.ok(knowledge.history.getVersion(item.versionId!));
    }

    for (const evidence of query.evidence) {
      const document = knowledge.history.getVersion(evidence.documentVersionId)!;

      assert.equal(
        Array.from(document.body).slice(evidence.location.start, evidence.location.end).join(''),
        evidence.text,
      );
    }
    console.log(
      JSON.stringify(
        {
          acceptance: 'passed',
          folder,
          first,
          replayedItems: replays.length,
          duplicatePublications: 0,
          evidenceCount: query.evidence.length,
        },
        null,
        2,
      ),
    );
  } finally {
    knowledge.close();
  }
} finally {
  app.close();
}
