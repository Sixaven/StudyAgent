import { performance } from 'node:perf_hooks';
import type { Clock } from '../../shared/contracts.js';
import type { KnowledgeQueryPort, KnowledgeReadStore, KnowledgeCandidate } from '../ports/ports.js';
import type { KnowledgeQuery, KnowledgeResult } from '../domain/results.js';
import type { Evidence } from '../domain/models.js';
import type { RetrievalEventSink } from '../ports/retrieval-events.js';
import { prepareQuery } from '../retrieval/query-policy.js';
import { evidenceFrom } from '../retrieval/evidence.js';
import { KnowledgeStorageError } from '../ports/ports.js';

export class QueryService implements KnowledgeQueryPort {
  constructor(
    private readonly store: KnowledgeReadStore,
    private readonly clock: Clock,
    private readonly events: RetrievalEventSink = {
      emit() {},
    },
  ) {}

  query(input: KnowledgeQuery): KnowledgeResult {
    const started = performance.now();
    const prepared = prepareQuery(input, this.clock);
    const { count, ...metadata } = prepared;
    let candidateCount = 0;
    let result: KnowledgeResult;

    try {
      const total = this.store.countCurrentDocuments();
      const filtered = this.store.countCurrentDocuments(metadata.filter);

      if (!total || !filtered) {
        result = {
          ...metadata,
          status: 'no_evidence',
          evidence: [],
          reason: !total ? 'empty_library' : 'filtered_out',
        };
      } else {
        const candidates =
          metadata.terms.length || (input.intent === 'news' && !input.query.trim())
            ? this.store.search({
                terms: metadata.terms,
                filter: metadata.filter,
                intent: input.intent,
                limit: 50,
                fieldWeights: [5, 3, 1],
              })
            : [];

        candidateCount = candidates.length;

        const selected: KnowledgeCandidate[] = [];
        const used = new Map<string, number>();

        for (const maximum of input.intent === 'news' ? [1] : [1, 2]) {
          for (const candidate of candidates) {
            if (selected.length === count) {
              break;
            }

            if (
              (used.get(candidate.document.id) ?? 0) >= maximum ||
              selected.some(
                (selectedCandidate) => selectedCandidate.chunk.id === candidate.chunk.id,
              )
            ) {
              continue;
            }

            selected.push(candidate);
            used.set(candidate.document.id, (used.get(candidate.document.id) ?? 0) + 1);
          }
        }

        const evidence = selected.map(evidenceFrom);

        result = evidence.length
          ? {
              ...metadata,
              status: 'found',
              evidence: evidence as [Evidence, ...Evidence[]],
            }
          : {
              ...metadata,
              status: 'no_evidence',
              evidence: [],
              reason: 'no_match',
            };
      }
    } catch (error) {
      result = {
        ...metadata,
        status: 'unavailable',
        evidence: [],
        reason: error instanceof KnowledgeStorageError ? error.reason : 'storage_unavailable',
      };
    }

    // Observability failure must not change a successful business result.
    try {
      this.events.emit({
        ...metadata,
        type: 'knowledge.retrieval',
        requestId: input.requestId,
        originalQuery: input.query,
        candidateCount,
        elapsedMs: performance.now() - started,
        status: result.status,
        ...('reason' in result
          ? {
              reason: result.reason,
            }
          : {}),
        references: result.evidence.map((evidenceItem) => ({
          documentVersionId: evidenceItem.documentVersionId,
          chunkId: evidenceItem.chunkId,
        })),
      });
    } catch {
      /* Sink owns its delivery policy. */
    }

    return result;
  }
}
