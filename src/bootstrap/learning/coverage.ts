import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { TopicService } from '../../business/learning/services/topic-service.js';
import { BusinessError } from '../../business/shared/contracts.js';
import type {
  KnowledgeQueryPort,
  KnowledgeReadStore,
} from '../../business/knowledge/ports/ports.js';
import type { SourceConfig } from '../../business/ingestion/domain/models.js';

const text = z.string().trim().min(1).max(200);
const coverageSchema = z
  .array(
    z
      .object({
        topicId: text,
        materials: z
          .array(z.object({ sourceId: text, stableId: text }).strict())
          .min(1)
          .max(20),
        questions: z
          .array(
            z
              .object({
                id: text,
                query: z
                  .string()
                  .min(1)
                  .refine((value) => value.trim().length > 0 && Array.from(value).length <= 500),
                requiredPoints: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
              })
              .strict(),
          )
          .min(1)
          .max(20),
      })
      .strict(),
  )
  .min(1)
  .max(100);

export type CoverageEntry = z.infer<typeof coverageSchema>[number];

export function parseCoverage(
  value: unknown,
  sources: readonly SourceConfig[],
): readonly CoverageEntry[] {
  const entries = coverageSchema.parse(value);
  const topicIds = new Set<string>();
  for (const entry of entries) {
    if (
      topicIds.has(entry.topicId) ||
      new Set(entry.questions.map((question) => question.id)).size !== entry.questions.length
    ) {
      throw new Error('Duplicate coverage topic or question');
    }
    topicIds.add(entry.topicId);
    const keys = new Set<string>();
    for (const material of entry.materials) {
      const key = JSON.stringify([material.sourceId, material.stableId]);
      const source = sources.find((candidate) => candidate.id === material.sourceId);
      if (
        keys.has(key) ||
        !source?.enabled ||
        source.kind !== 'documents' ||
        !source.pages?.some((page) => page.stableId === material.stableId)
      ) {
        throw new Error('Unknown, disabled or duplicate foundation material');
      }
      keys.add(key);
    }
  }
  return entries;
}

export function loadCoverage(
  sources: readonly SourceConfig[],
  path = 'config/learning/coverage.json',
) {
  return parseCoverage(JSON.parse(readFileSync(path, 'utf8')), sources);
}

export interface CoverageAccess {
  topics: Pick<TopicService, 'get'>;
  history: Pick<KnowledgeReadStore, 'getCurrentVersion'>;
  query: KnowledgeQueryPort;
}

/** Read-only diagnostic: retrieved evidence always needs a human content review. */
export function checkCoverage(access: CoverageAccess, entries: readonly CoverageEntry[]) {
  return entries.map((entry) => {
    let topicStatus: 'configured' | 'missing' | 'unavailable' = 'configured';
    try {
      access.topics.get(entry.topicId);
    } catch (error) {
      topicStatus =
        error instanceof BusinessError && error.code === 'not_found' ? 'missing' : 'unavailable';
    }
    const materials = entry.materials.map((material) => {
      try {
        const version = access.history.getCurrentVersion(
          JSON.stringify([material.sourceId, material.stableId]),
        );
        return {
          ...material,
          status: version ? ('published' as const) : ('missing' as const),
          versionId: version?.id ?? null,
        };
      } catch {
        return { ...material, status: 'unavailable' as const, versionId: null };
      }
    });
    const expectedVersions = new Set(materials.map((material) => material.versionId));
    const questions = entry.questions.map((question) => {
      try {
        const result = access.query.query({
          requestId: `coverage:${entry.topicId}:${question.id}`,
          query: question.query,
          intent: 'learning',
          count: 5,
        });
        const expectedEvidence = result.evidence.filter((evidence) =>
          expectedVersions.has(evidence.documentVersionId),
        );
        let status:
          | 'needs_content_review'
          | 'evidence_outside_scope'
          | 'no_evidence'
          | 'unavailable';
        if (result.status === 'unavailable') {
          status = 'unavailable';
        } else if (result.status === 'no_evidence') {
          status = 'no_evidence';
        } else if (!expectedEvidence.length) {
          status = 'evidence_outside_scope';
        } else {
          status = 'needs_content_review';
        }
        return {
          ...question,
          status,
          reason: 'reason' in result ? result.reason : null,
          evidence: result.evidence,
          expectedEvidence,
        };
      } catch {
        return {
          ...question,
          status: 'unavailable' as const,
          reason: 'storage_unavailable',
          evidence: [],
          expectedEvidence: [],
        };
      }
    });
    return {
      topicId: entry.topicId,
      topicStatus,
      materials,
      questions,
      contentReview: 'pending' as const,
    };
  });
}

export function hasCoverageGaps(report: ReturnType<typeof checkCoverage>): boolean {
  return report.some(
    (entry) =>
      entry.topicStatus !== 'configured' ||
      entry.materials.some((material) => material.status !== 'published') ||
      entry.questions.some((question) => question.status !== 'needs_content_review'),
  );
}
