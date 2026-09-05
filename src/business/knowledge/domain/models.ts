import type { UtcTimestamp } from '../../shared/contracts.js';

export type SourceType =
  | 'official_release'
  | 'official_documentation'
  | 'official_blog'
  | 'paper_abstract';

export interface FragmentLocation {
  readonly sectionPath: readonly string[];
  /** Unicode code-point offsets into cleaned document, [start, end). */
  readonly start: number;
  readonly end: number;
  readonly anchor?: string;
}

export interface SourceDocument {
  readonly id: string;
  readonly logicalKey: string;
  readonly sourceId: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly sourceType: SourceType;
  readonly publisher: string;
  readonly publishedAt: UtcTimestamp | null;
  readonly fetchedAt: UtcTimestamp;
  readonly contentHash: string;
  readonly body: string;
  readonly previousVersionId: string | null;
  readonly rawArchiveId: string | null;
  readonly tags: readonly string[];
}

export interface KnowledgeChunk {
  readonly id: string;
  readonly documentVersionId: string;
  readonly sequence: number;
  readonly text: string;
  readonly location: FragmentLocation;
}

/** Query transport; learning steps may persist a snapshot, not a separate Evidence entity. */
export interface Evidence {
  readonly documentVersionId: string;
  readonly chunkId: string;
  readonly text: string;
  readonly title: string;
  readonly sourceType: SourceType;
  readonly publishedAt: UtcTimestamp | null;
  readonly originalUrl: string;
  readonly location: FragmentLocation;
}
