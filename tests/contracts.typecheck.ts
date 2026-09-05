import type { LearningStep } from '../src/business/learning/models.js';
import type { KnowledgeQueryPort } from '../src/business/knowledge/ports.js';
import type { KnowledgeResult } from '../src/business/knowledge/results.js';
import type { LearningStore } from '../src/business/learning/learning-store.js';
import { utcTimestamp } from '../src/business/shared/contracts.js';

const base = { id: 'step', sessionId: 'session', sequence: 0, content: 'Explain MCP', references: [], createdAt: utcTimestamp('2026-09-05T00:00:00.000Z') } as const;
const waiting: LearningStep = { ...base, kind: 'question', assessmentLevel: 2, status: 'awaiting_answer', submission: null };
// @ts-expect-error A completed assessment must contain its answer and evaluation.
const invalidStep: LearningStep = { ...base, kind: 'question', assessmentLevel: 2, status: 'completed', submission: null };
// @ts-expect-error found cannot carry an empty Evidence list.
const invalidResult: KnowledgeResult = { status: 'found', evidence: [], terms: [], filter: {}, strategyVersion: '1' };
function boundaryChecks(query: KnowledgeQueryPort, store: LearningStore): void {
  // @ts-expect-error The Agent-facing query capability cannot publish documents.
  query.publish({});
  // @ts-expect-error Persistence transactions cannot await network/model requests.
  store.transaction(async () => 1);
}
void waiting; void invalidStep; void invalidResult; void boundaryChecks;
