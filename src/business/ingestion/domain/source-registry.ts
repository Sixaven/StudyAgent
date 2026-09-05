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
      !['github', 'feed'].includes(source.kind) ||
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
      new RegExp(source.articlePattern, 'u').test(u.href)
    );
  } catch {
    return false;
  }
}
