import type { UtcTimestamp } from '../../shared/contracts.js';

export interface RawMetadata {
  readonly sourceId: string;
  readonly url: string;
  readonly fetchedAt: UtcTimestamp;
  readonly contentType: string;
}

export interface ArchivedResponse {
  readonly bytes: Uint8Array;
  readonly metadata: RawMetadata;
}

/** Archive IDs are opaque; an archived object can exist without being published. */
export interface RawArchive {
  put(input: ArchivedResponse): string;
  get(id: string): ArchivedResponse | null;
}
