import type { ArchivedResponse } from './raw-archive.js';
import type { Candidate, DiscoveryPage, SourceConfig } from '../domain/models.js';

export interface SourceAdapter {
  discover(
    source: SourceConfig,
    cursor: string | null,
    since: string,
    signal?: AbortSignal,
  ): Promise<DiscoveryPage>;
  fetch(
    source: SourceConfig,
    candidate: Candidate,
    signal?: AbortSignal,
  ): Promise<ArchivedResponse>;
}

export interface ContentParser {
  parse(response: ArchivedResponse): string;
  anchors?(response: ArchivedResponse): ReadonlyMap<string, string>;
}
