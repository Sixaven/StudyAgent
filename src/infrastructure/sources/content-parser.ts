import { load } from 'cheerio';
import TurndownService from 'turndown';
import type { ContentParser } from '../../business/ingestion/ports/source-adapter.js';
import type { ArchivedResponse } from '../../business/ingestion/ports/raw-archive.js';
import { IngestionError } from '../../business/ingestion/domain/models.js';

export class ArticleContentParser implements ContentParser {
  anchors(response: ArchivedResponse): ReadonlyMap<string, string> {
    const result = new Map<string, string>();
    const duplicates = new Set<string>();

    if (!response.metadata.contentType.includes('html')) {
      return result;
    }

    const $ = load(Buffer.from(response.bytes).toString('utf8'));
    const root = $('article').first().length ? $('article').first() : $('main').first();

    root.find('h1,h2,h3,h4,h5,h6').each((_i, el) => {
      const heading = $(el);
      const title = heading.text().trim();
      const anchor = heading.attr('id');

      if (result.has(title)) {
        duplicates.add(title);
      }

      if (anchor) {
        result.set(title, anchor);
      }
    });

    for (const title of duplicates) {
      result.delete(title);
    }

    return result;
  }

  parse(response: ArchivedResponse): string {
    const text = Buffer.from(response.bytes).toString('utf8');

    if (response.metadata.contentType.includes('json')) {
      try {
        const r: unknown = JSON.parse(text);

        if (!r || typeof r !== 'object' || !('body' in r) || typeof r.body !== 'string') {
          throw new Error();
        }

        return r.body;
      } catch {
        throw new IngestionError('parse_error');
      }
    }

    if (
      response.metadata.contentType.includes('markdown') ||
      response.metadata.contentType.startsWith('text/plain')
    ) {
      return text;
    }

    if (!response.metadata.contentType.includes('html')) {
      throw new IngestionError('unsupported_content_type');
    }

    const $ = load(text);

    $('script,style,nav,header,footer,aside,form,button,noscript').remove();

    const root = $('article').first().length ? $('article').first() : $('main').first();

    if (!root.length) {
      throw new IngestionError('article_not_found');
    }

    const converter = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
    });

    return converter.turndown(root.html() ?? '');
  }
}
