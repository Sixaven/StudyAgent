import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { utcTimestamp } from '../../business/shared/contracts.js';
import type { SourceAdapter } from '../../business/ingestion/ports/source-adapter.js';
import {
  IngestionError,
  type Candidate,
  type SourceConfig,
  type DiscoveryPage,
} from '../../business/ingestion/domain/models.js';
import { allowsArticle } from '../../business/ingestion/domain/source-registry.js';
import type { HttpClient } from './http-client.js';

type XmlNode = Record<string, unknown>;

function list(input: unknown): unknown[] {
  if (input == null) {
    return [];
  }

  if (Array.isArray(input)) {
    return input;
  }

  return [input];
}

function value(input: unknown): string {
  if (typeof input === 'string') {
    return input;
  }

  if (input && typeof input === 'object') {
    return value((input as XmlNode)['#text']);
  }

  return '';
}

export class FeedAdapter implements SourceAdapter {
  constructor(private readonly http: HttpClient) {}

  async discover(
    source: SourceConfig,
    cursor: string | null,
    since: string,
    signal?: AbortSignal,
  ): Promise<DiscoveryPage> {
    let candidates: Candidate[];

    if (cursor !== null) {
      try {
        candidates = JSON.parse(cursor) as Candidate[];

        if (!Array.isArray(candidates)) {
          throw new Error();
        }
      } catch {
        throw new IngestionError('invalid_cursor');
      }
    } else {
      const response = await this.http.get(source.entryUrl, (u) => u === source.entryUrl, signal);
      const xml = Buffer.from(response.bytes).toString('utf8');

      if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) {
        throw new IngestionError('parse_error');
      }

      const parsed = new XMLParser({
        ignoreAttributes: false,
        parseTagValue: false,
        trimValues: true,
      }).parse(xml) as XmlNode;
      const rss = parsed['rss'] as XmlNode | undefined;
      const feed = parsed['feed'] as XmlNode | undefined;

      if (!rss && !feed) {
        throw new IngestionError('parse_error');
      }

      const channel = rss?.['channel'] as XmlNode | undefined;

      candidates = [];

      for (const row of list(channel?.['item'] ?? feed?.['entry'])) {
        if (!row || typeof row !== 'object') {
          continue;
        }

        const r = row as XmlNode;
        const links = list(r['link']);
        const alternate = links.find(
          (v) =>
            typeof v === 'object' &&
            v !== null &&
            (!(v as XmlNode)['@_rel'] || (v as XmlNode)['@_rel'] === 'alternate'),
        ) as XmlNode | undefined;
        const url = alternate ? value(alternate['@_href']) : value(r['link']);
        const title = value(r['title']);
        const date = Date.parse(value(r['pubDate'] ?? r['published'] ?? r['updated']));

        if (!allowsArticle(source, url) || !Number.isFinite(date) || date < Date.parse(since)) {
          continue;
        }

        candidates.push({
          stableId: value(r['guid'] ?? r['id']) || url,
          title,
          url,
          publishedAt: new Date(date).toISOString(),
          summary: value(r['description'] ?? r['summary']),
        });
      }
      candidates = [
        ...new Map(candidates.map((candidate) => [candidate.stableId, candidate])).values(),
      ];
    }

    // Snapshot remaining entries, not a fragile offset into a changing RSS feed.
    return {
      candidates: candidates.slice(0, 50),
      nextCursor: candidates.length > 50 ? JSON.stringify(candidates.slice(50)) : null,
    };
  }

  async fetch(source: SourceConfig, candidate: Candidate, signal?: AbortSignal) {
    const r = await this.http.get(candidate.url, (u) => allowsArticle(source, u), signal);

    return {
      bytes: r.bytes,
      metadata: {
        sourceId: source.id,
        url: r.url,
        fetchedAt: utcTimestamp(new Date().toISOString()),
        contentType: r.contentType,
      },
    };
  }
}
