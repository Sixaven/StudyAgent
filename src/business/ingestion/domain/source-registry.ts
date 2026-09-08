import type { SourceConfig } from './models.js';
import { IngestionError } from './models.js';

export function sourceRegistry(value: unknown): readonly SourceConfig[] {
  if (!Array.isArray(value)) {
    throw new IngestionError('invalid_source_config');
  }

  const ids = new Set<string>();

  for (const source of value as SourceConfig[]) {
    if (
      !source ||
      !/^[a-z0-9-]+$/.test(source.id) ||
      ids.has(source.id) ||
      !source.name?.trim() ||
      !source.publisher?.trim() ||
      !['github', 'feed', 'documents'].includes(source.kind) ||
      source.trust !== 'official' ||
      typeof source.enabled !== 'boolean' ||
      !Number.isSafeInteger(source.intervalMs) ||
      source.intervalMs < 60000 ||
      !Array.isArray(source.tags) ||
      !source.tags.every((v) => typeof v === 'string') ||
      !Array.isArray(source.keywords) ||
      !source.keywords.every((v) => typeof v === 'string' && v.trim()) ||
      !['official_release', 'official_blog', 'official_documentation', 'paper_abstract'].includes(
        source.sourceType,
      )
    ) {
      throw new IngestionError('invalid_source_config');
    }

    try {
      const u = new URL(source.entryUrl);

      if (u.protocol !== 'https:' || u.username || u.password || u.hash) {
        throw new Error();
      }

      if (!source.articlePattern.startsWith('^https://') || !source.articlePattern.endsWith('$')) {
        throw new Error();
      }

      new RegExp(source.articlePattern, 'u');

      if (source.kind === 'documents') {
        if (
          source.sourceType !== 'official_documentation' ||
          !Array.isArray(source.pages) ||
          source.pages.length < 1 ||
          source.pages.length > 100
        ) {
          throw new Error();
        }
        const pageIds = new Set<string>();
        const urls = new Set<string>();
        for (const page of source.pages) {
          if (
            !page ||
            typeof page.stableId !== 'string' ||
            !page.stableId.trim() ||
            typeof page.title !== 'string' ||
            !page.title.trim() ||
            typeof page.url !== 'string'
          ) {
            throw new Error();
          }
          const pageUrl = new URL(page.url);
          if (
            pageUrl.protocol !== 'https:' ||
            pageUrl.origin !== u.origin ||
            pageUrl.username ||
            pageUrl.password ||
            pageUrl.hash ||
            pageUrl.href !== page.url ||
            pageIds.has(page.stableId) ||
            urls.has(page.url) ||
            !new RegExp(source.articlePattern, 'u').test(page.url)
          ) {
            throw new Error();
          }
          pageIds.add(page.stableId);
          urls.add(page.url);
        }
      } else if (source.pages !== undefined) {
        throw new Error();
      }

      if (
        source.kind === 'github' &&
        (u.hostname !== 'api.github.com' ||
          !/^\/repos\/[\w.-]+\/[\w.-]+\/releases$/.test(u.pathname) ||
          u.search)
      ) {
        throw new Error();
      }
    } catch {
      throw new IngestionError('invalid_source_config');
    }
    ids.add(source.id);
  }

  return Object.freeze(
    (value as SourceConfig[]).map((source) =>
      Object.freeze({
        ...source,
        tags: Object.freeze([...source.tags]),
        keywords: Object.freeze([...source.keywords]),
        ...(source.pages
          ? { pages: Object.freeze(source.pages.map((page) => Object.freeze({ ...page }))) }
          : {}),
      }),
    ),
  );
}

export function allowsArticle(source: SourceConfig, url: string): boolean {
  try {
    const u = new URL(url);

    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.hash &&
      (source.kind !== 'documents' || source.pages?.some((page) => page.url === u.href) === true) &&
      new RegExp(source.articlePattern, 'u').test(u.href)
    );
  } catch {
    return false;
  }
}
