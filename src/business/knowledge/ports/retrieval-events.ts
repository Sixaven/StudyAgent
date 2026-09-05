import type { QueryMetadata, KnowledgeResult } from '../domain/results.js';

export interface RetrievalEvent extends QueryMetadata {
  readonly type: 'knowledge.retrieval';
  readonly requestId: string;
  readonly originalQuery: string;
  readonly candidateCount: number;
  readonly elapsedMs: number;
  readonly status: KnowledgeResult['status'];
  readonly reason?: string;
  readonly references: readonly {
    documentVersionId: string;
    chunkId: string;
  }[];
}

export interface RetrievalEventSink {
  emit(event: RetrievalEvent): void;
}
