import type { UtcTimestamp } from '../../shared/contracts.js';
import type { Evidence, SourceType } from './models.js';

export type QueryIntent = 'learning' | 'question' | 'practice_feedback' | 'news';

export interface KnowledgeFilter {
  readonly sourceTypes?: readonly SourceType[];
  readonly from?: UtcTimestamp;
  readonly to?: UtcTimestamp;
}

export interface KnowledgeQuery {
  readonly requestId: string;
  readonly query: string;
  readonly intent: QueryIntent;
  readonly supplementalTerms?: readonly string[];
  readonly filter?: KnowledgeFilter;
  /** Evidence count for learning; document count for news. */
  readonly count?: number;
}

export interface QueryMetadata {
  readonly terms: readonly string[];
  readonly filter: KnowledgeFilter;
  readonly strategyVersion: string;
}

export type KnowledgeResult = QueryMetadata &
  (
    | {
        readonly status: 'found';
        readonly evidence: readonly [Evidence, ...Evidence[]];
      }
    | {
        readonly status: 'no_evidence';
        readonly evidence: readonly [];
        readonly reason: 'empty_library' | 'filtered_out' | 'no_match';
      }
    | {
        readonly status: 'unavailable';
        readonly evidence: readonly [];
        readonly reason: 'storage_unavailable' | 'index_unavailable';
      }
  );
