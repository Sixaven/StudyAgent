import type { SourceConfig } from './models.js';
import { IngestionError } from './models.js';
export function sourceRegistry(value: unknown): readonly SourceConfig[] {
  if (!Array.isArray(value)) throw new IngestionError('invalid_source_config');
  const ids = new Set<string>();
  for (const s of value as SourceConfig[]) {
    if (!s || !/^[a-z0-9-]+$/.test(s.id) || ids.has(s.id) || !s.name?.trim() || !s.publisher?.trim() ||
      !['github', 'feed'].includes(s.kind) || s.trust !== 'official' || typeof s.enabled !== 'boolean' ||
      !Number.isSafeInteger(s.intervalMs) || s.intervalMs < 60000 ||
      !Array.isArray(s.tags) || !s.tags.every(v => typeof v === 'string') ||
      !Array.isArray(s.keywords) || !s.keywords.every(v => typeof v === 'string' && v.trim()) ||
      !['official_release', 'official_blog', 'official_documentation', 'paper_abstract'].includes(s.sourceType)) throw new IngestionError('invalid_source_config');
    try {
      const u = new URL(s.entryUrl);
      if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw new Error();
      if (!s.articlePattern.startsWith('^https://') || !s.articlePattern.endsWith('$')) throw new Error();
      new RegExp(s.articlePattern, 'u');
      if (s.kind === 'github' && (u.hostname !== 'api.github.com' || !/^\/repos\/[\w.-]+\/[\w.-]+\/releases$/.test(u.pathname) || u.search)) throw new Error();
    } catch { throw new IngestionError('invalid_source_config'); }
    ids.add(s.id);
  }
  return Object.freeze((value as SourceConfig[]).map(s => Object.freeze({ ...s, tags: Object.freeze([...s.tags]), keywords: Object.freeze([...s.keywords]) })));
}
export function allowsArticle(source: SourceConfig, url: string): boolean {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !u.hash && new RegExp(source.articlePattern, 'u').test(u.href); } catch { return false; }
}
