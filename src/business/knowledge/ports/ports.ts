import type { UtcTimestamp } from '../../shared/contracts.js';
import type { KnowledgeChunk, SourceDocument } from '../domain/models.js';
import type {
  KnowledgeQuery,
  KnowledgeResult,
  KnowledgeFilter,
  QueryIntent,
} from '../domain/results.js';

export interface KnowledgeQueryPort {
  query(input: KnowledgeQuery): KnowledgeResult;
}

/** Normalized complete publication. Store assigns previousVersionId; rawArchiveId is opaque. */
export interface KnowledgePublication {
  readonly document: SourceDocument;
  readonly chunks: readonly KnowledgeChunk[];
}

export type PublicationResult =
  | {
      readonly status: 'published' | 'unchanged';
      readonly documentVersionId: string;
    }
  | {
      readonly status: 'invalid_input';
      readonly reason: string;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'storage_unavailable' | 'index_unavailable';
    };

export interface KnowledgePublishPort {
  publish(input: KnowledgePublication): PublicationResult;
}

/** Safe infrastructure failure without SQL, local paths or driver messages. */
export class KnowledgeStorageError extends Error {
  constructor(readonly reason: 'storage_unavailable' | 'index_unavailable') {
    super(reason);
  }
}

export interface KnowledgeCandidate {
  readonly document: SourceDocument;
  readonly chunk: KnowledgeChunk;
  readonly score: number;
}

export interface CandidateQuery {
  readonly terms: readonly string[];
  readonly filter: KnowledgeFilter;
  readonly intent: QueryIntent;
  readonly limit: number;
  readonly fieldWeights: readonly [number, number, number];
}

/** Search only current fully published versions; explicit version reads also allow history. */
export interface KnowledgeReadStore {
  getVersion(id: string): SourceDocument | null;
  getChunks(versionId: string): readonly KnowledgeChunk[];
  getCurrentVersion(logicalKey: string): SourceDocument | null;
  search(input: CandidateQuery): readonly KnowledgeCandidate[];
  countCurrentDocuments(filter?: KnowledgeFilter): number;
}

export interface KnowledgePublishStore {
  /** Version, chunks, FTS and current pointer commit atomically; duplicate hash is unchanged. */
  publishAtomically(input: KnowledgePublication): PublicationResult;
  touchFetchedAt(versionId: string, at: UtcTimestamp): void;
}
