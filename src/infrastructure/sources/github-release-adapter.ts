import { utcTimestamp } from '../../business/shared/contracts.js';
import type { SourceAdapter } from '../../business/ingestion/ports/source-adapter.js';
import {
  IngestionError,
  type SourceConfig,
  type Candidate,
  type DiscoveryPage,
} from '../../business/ingestion/domain/models.js';
import { allowsArticle } from '../../business/ingestion/domain/source-registry.js';
import type { HttpClient } from './http-client.js';

export class GithubReleaseAdapter implements SourceAdapter {
  constructor(private readonly http: HttpClient) {}

  async discover(
    source: SourceConfig,
    cursor: string | null,
    since: string,
    signal?: AbortSignal,
  ): Promise<DiscoveryPage> {
    const page = cursor === null ? 1 : Number(cursor);

    if (!Number.isSafeInteger(page) || page < 1) {
      throw new IngestionError('invalid_cursor');
    }

    const url = `${source.entryUrl}?per_page=50&page=${page}`;
    const response = await this.http.get(url, (u) => u === url, signal);
    let rows: unknown;

    try {
      rows = JSON.parse(Buffer.from(response.bytes).toString('utf8'));
    } catch {
      throw new IngestionError('parse_error');
    }

    if (!Array.isArray(rows)) {
      throw new IngestionError('parse_error');
    }

    const candidates: Candidate[] = [];

    for (const r of rows as Record<string, unknown>[]) {
      if (!r || r['draft'] !== false || r['prerelease'] !== false) {
        continue;
      }

      const date = typeof r['published_at'] === 'string' ? Date.parse(r['published_at']) : NaN;

      if (!Number.isFinite(date) || date < Date.parse(since)) {
        continue;
      }

      if (
        !Number.isSafeInteger(r['id']) ||
        typeof r['html_url'] !== 'string' ||
        !allowsArticle(source, r['html_url'])
      ) {
        continue;
      }

      candidates.push({
        stableId: String(r['id']),
        title: String(r['name'] || r['tag_name'] || ''),
        url: r['html_url'],
        publishedAt: new Date(date).toISOString(),
        summary: '',
      });
    }

    return {
      candidates,
      nextCursor: rows.length === 50 ? String(page + 1) : null,
    };
  }

  async fetch(source: SourceConfig, candidate: Candidate, signal?: AbortSignal) {
    if (!/^\d+$/.test(candidate.stableId) || !allowsArticle(source, candidate.url)) {
      throw new IngestionError('url_not_allowed');
    }

    const url = `${source.entryUrl}/${candidate.stableId}`;
    const r = await this.http.get(url, (u) => u === url, signal);

    try {
      const v = JSON.parse(Buffer.from(r.bytes).toString('utf8')) as Record<string, unknown>;

      if (
        String(v['id']) !== candidate.stableId ||
        v['draft'] !== false ||
        v['prerelease'] !== false ||
        v['html_url'] !== candidate.url
      ) {
        throw new Error();
      }
    } catch {
      throw new IngestionError('invalid_release');
    }

    return {
      bytes: r.bytes,
      metadata: {
        sourceId: source.id,
        url: r.url,
        fetchedAt: utcTimestamp(new Date().toISOString()),
        contentType: 'application/json',
      },
    };
  }
}
