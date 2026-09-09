import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBusinessSystem } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { createAgentBusiness } from '../../src/bootstrap/agent/business-adapter.js';
import { createLearningRunner } from '../../src/agent/learning/learning-task.js';
import { createScriptEngine } from '../../fixtures/agent/langchain/script.js';
import {
  persistentSource,
  publishAgentFixture,
} from '../../scripts/support/agent/persistent-fixture.js';
import { normalizeDocument } from '../../src/business/knowledge/processing/normalization.js';
import { chunkDocument } from '../../src/business/knowledge/processing/chunking.js';
import type { Model } from '../../src/agent/contracts.js';

for (const engineName of ['manual', 'langchain'] as const) {
  test(`${engineName}: budget-selected evidence passes SQLite reference validation unchanged`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'studyagent-budget-'));
    const config = loadConfig({
      STUDY_DATABASE_PATH: join(directory, 'learning.sqlite'),
      STUDY_RAW_FILES_PATH: join(directory, 'raw'),
    });
    const system = openBusinessSystem({ config, sources: [persistentSource] });
    try {
      publishAgentFixture(system);
      const document = normalizeDocument({
        sourceId: persistentSource.id,
        stableId: 'huge-code-fixture',
        url: 'https://example.org/huge-code-fixture',
        title: 'Agent tools code',
        publisher: 'Local test fixture',
        sourceType: 'official_release',
        body: '```ts\n' + 'Agent tools execution();\n'.repeat(1500) + '```',
        fetchedAt: '2026-09-06T00:00:00.000Z',
        publishedAt: '2026-09-06T00:00:00.000Z',
      });
      const chunks = chunkDocument(document);
      assert.ok(chunks.some((chunk) => chunk.text.length > 20000));
      system.management.publish.publish({ document, chunks });
      const query = system.knowledge.query.query({
        requestId: 'check',
        query: 'Agent',
        intent: 'learning',
        count: 3,
      });
      assert.equal(query.status, 'found');
      assert.ok(query.evidence.some((item) => item.text.length > 20000));
      const small = query.evidence.find((item) => item.text.length < 2000)!;
      assert.ok(small);
      let rounds = 0;
      const model: Model = async (context) => {
        rounds += 1;
        if (rounds === 1) {
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'search',
                name: 'search_evidence',
                arguments: { query: 'Agent', count: 3 },
              },
            ],
          };
        }
        if (rounds === 2) {
          const result = context.messages.find((message) => message.role === 'tool')!;
          assert.doesNotMatch(JSON.stringify(result), /execution\(\)/);
          assert.match(JSON.stringify(result), /Local simulated teaching material/);
          const omitted = query.evidence.find((item) => item.text.length > 20000)!;
          return {
            kind: 'tools',
            calls: [
              {
                callId: 'guess',
                name: 'save_step',
                arguments: {
                  kind: 'question',
                  content: 'Guessed citation',
                  assessmentLevel: 1,
                  evidenceIds: [omitted.documentVersionId + ':' + omitted.chunkId],
                },
              },
            ],
          };
        }
        const rejected = context.messages.filter((message) => message.role === 'tool').at(-1)!;
        assert.equal(rejected.observation.result.status, 'invalid_input');
        return {
          kind: 'tools',
          calls: [
            {
              callId: 'save',
              name: 'save_step',
              arguments: {
                kind: 'question',
                content: 'Who executes tools?',
                assessmentLevel: 1,
                evidenceIds: [small.documentVersionId + ':' + small.chunkId],
              },
            },
          ],
        };
      };
      const result = await createLearningRunner({
        business: createAgentBusiness(system),
        engine: createScriptEngine(engineName, model),
      }).run({
        action: 'start',
        userId: 'budget-user',
        requestId: 'budget-start',
        topic: 'Agent',
        availableMinutes: 20,
        goal: 'Learn tools',
      });
      assert.equal(result.task?.reason, 'completed');
      assert.equal(rounds, 3);
      const saved = result.snapshot!.currentStep!.references[0]!;
      assert.equal(saved.text, small.text);
      assert.deepEqual(saved.location, small.location);
      assert.equal(saved.documentVersionId, small.documentVersionId);
      const restored = system.learning.context.getSession(
        'budget-user',
        result.snapshot!.session.id,
      );
      assert.deepEqual(restored.currentStep!.references[0], saved);
    } finally {
      await system.close();
    }
  });
}
