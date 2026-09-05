import type { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { loadSources } from '../../../src/bootstrap/ingestion.js';
import { normalizeDocument } from '../../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../../src/business/knowledge/processing/chunking.js';

export const persistentSource = loadSources().find(
  (source) => source.id === 'openai-agents-python',
)!;
export const persistentUser = 'agent-m4-demo';

/** Explicit local simulation, published through the same port as real ingestion. */
export function publishAgentFixture(system: ReturnType<typeof openBusinessSystem>, version = 1) {
  system.learning.topics.create({
    id: 'agent-m4-topic',
    name: 'Agent',
    aliases: [],
    parentId: null,
  });
  const document = normalizeDocument({
    sourceId: persistentSource.id,
    stableId: 'agent-m4-local-fixture',
    url: 'https://example.org/studyagent-m4-local-fixture',
    title: 'Local simulation: Agent learning',
    publisher: 'StudyAgent local fixture (not an official publication)',
    sourceType: 'official_release',
    body:
      '# Agent\n\n' +
      'Local simulated teaching material: Agent Runtime executes validated tools and returns results to the model. Business services persist learning facts and original evidence. '.repeat(
        2,
      ) +
      '\n\nLocal simulation version ' +
      version,
    fetchedAt: '2026-09-06T00:00:00.000Z',
    publishedAt: '2026-09-06T00:00:00.000Z',
  });
  return system.management.publish.publish({ document, chunks: chunkDocument(document) });
}
