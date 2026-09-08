import { createHash } from 'node:crypto';
import { utcTimestamp } from '../../../business/shared/contracts.js';
import {
  IngestionError,
  type Candidate,
  type SourceConfig,
} from '../../../business/ingestion/domain/models.js';
import type { SourceAdapter } from '../../../business/ingestion/ports/source-adapter.js';
import { allowsArticle } from '../../../business/ingestion/domain/source-registry.js';
import type { HttpClient } from '../http-client.js';

/** A bounded maintained page list, never a recursive crawler. */
export class DocumentPageAdapter implements SourceAdapter {
  constructor(private readonly http: HttpClient) {}

  async discover(
    source: SourceConfig,
    cursor: string | null,
    _since: string,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (source.kind !== 'documents' || !source.pages) {
      throw new IngestionError('invalid_source_config');
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(source.pages)).digest('hex');
    let offset = 0;
    if (cursor !== null) {
      try {
        const saved = JSON.parse(cursor);
        if (
          !Number.isSafeInteger(saved.offset) ||
          saved.offset < 0 ||
          saved.offset >= source.pages.length
        ) {
          throw new Error();
        }
        // A changed maintained list starts a new scan instead of skipping new pages.
        if (saved.fingerprint === fingerprint) {
          offset = saved.offset;
        }
      } catch {
        throw new IngestionError('invalid_cursor');
      }
    }
    const candidates: Candidate[] = source.pages.slice(offset, offset + 50).map((page) => ({
      ...page,
      publishedAt: null,
      summary: page.title,
    }));
    return {
      candidates,
      nextCursor:
        offset + 50 < source.pages.length
          ? JSON.stringify({ fingerprint, offset: offset + 50 })
          : null,
    };
  }

  async fetch(source: SourceConfig, candidate: Candidate, signal?: AbortSignal) {
    const page = source.pages?.find(
      (entry) => entry.stableId === candidate.stableId && entry.url === candidate.url,
    );
    if (source.kind !== 'documents' || !page || !allowsArticle(source, candidate.url)) {
      throw new IngestionError('source_not_allowed');
    }
    // Even another configured page is not a redirect alias for this document.
    const response = await this.http.get(
      page.url,
      (url) => url === page.url && allowsArticle(source, url),
      signal,
    );
    if (response.url !== page.url) {
      throw new IngestionError('source_not_allowed');
    }
    return {
      bytes: response.bytes,
      metadata: {
        sourceId: source.id,
        url: response.url,
        fetchedAt: utcTimestamp(new Date().toISOString()),
        contentType: response.contentType,
      },
    };
  }
}
