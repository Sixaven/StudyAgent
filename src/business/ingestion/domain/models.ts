import type { SourceType } from '../../knowledge/domain/models.js';

export interface SourceConfig {
  readonly id: string;
  readonly name: string;
  readonly kind: 'github' | 'feed' | 'documents';
  readonly pages?: readonly DocumentPage[];
  readonly entryUrl: string;
  readonly articlePattern: string;
  readonly sourceType: SourceType;
  readonly publisher: string;
  readonly trust: 'official';
  readonly tags: readonly string[];
  readonly keywords: readonly string[];
  readonly enabled: boolean;
  readonly intervalMs: number;
}

export interface DocumentPage {
  readonly stableId: string;
  readonly title: string;
  readonly url: string;
}

export interface Candidate {
  readonly stableId: string;
  readonly title: string;
  readonly url: string;
  readonly publishedAt: string | null;
  readonly summary: string;
}

export interface DiscoveryPage {
  readonly candidates: readonly Candidate[];
  readonly nextCursor: string | null;
}

export interface SourceState {
  readonly cursor: string | null;
  readonly windowStart: string | null;
  readonly nextRunAt: string | null;
  readonly retryAfterAt?: string | null;
}

export type Stage = 'discovery' | 'fetch' | 'archive' | 'parse' | 'quality' | 'publish';

export interface ItemResult {
  readonly key: string;
  readonly candidate: Candidate;
  readonly status: 'pending' | 'published' | 'skipped' | 'failed';
  readonly stage: Stage;
  readonly reason: string | null;
  readonly versionId: string | null;
  readonly archiveId: string | null;
  readonly retries: number;
  readonly durationMs: number;
}

export interface SourceResult {
  readonly sourceId: string;
  readonly status: 'completed' | 'failed' | 'deferred' | 'busy';
  readonly candidates: number;
  readonly published: number;
  readonly skipped: number;
  readonly failed: number;
  readonly retries: number;
  readonly durationMs: number;
  readonly reason: string | null;
  readonly failureStage: Stage | null;
}

export interface RunResult {
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly sources: readonly SourceResult[];
}

export class IngestionError extends Error {
  constructor(
    readonly code: string,
    readonly transient = false,
    readonly retryAfterMs: number | null = null,
  ) {
    super(code);
  }
}

export function safeReason(error: unknown): string {
  return error instanceof IngestionError ? error.code : 'internal_error';
}
