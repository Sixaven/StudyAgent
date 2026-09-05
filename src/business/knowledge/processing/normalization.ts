import { createHash } from 'node:crypto';
import { BusinessError, utcTimestamp } from '../../shared/contracts.js';
import type { SourceDocument, SourceType } from '../domain/models.js';

export const sourceTypes: readonly SourceType[] = [
  'official_release',
  'official_documentation',
  'official_blog',
  'paper_abstract',
];
export const hashContent = (body: string): string =>
  createHash('sha256').update(body).digest('hex');

export function canonicalUrl(value: string): string {
  const url = new URL(value);

  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new BusinessError('invalid_input', 'Expected HTTPS URL without credentials');
  }

  url.hash = '';

  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key)) {
      url.searchParams.delete(key);
    }
  }

  return url.href;
}

export interface DocumentInput {
  readonly sourceId: string;
  readonly stableId?: string;
  readonly url: string;
  readonly title: string;
  readonly sourceType: SourceType;
  readonly publisher: string;
  readonly body: string;
  readonly fetchedAt: string;
  readonly publishedAt?: string | null;
  readonly rawArchiveId?: string | null;
  readonly tags?: readonly string[];
}

/** Body is already extracted Markdown/plain text; site parsing belongs to source adapters. */
export function normalizeDocument(input: DocumentInput): SourceDocument {
  if (
    !input.sourceId?.trim() ||
    !input.title?.trim() ||
    !input.publisher?.trim() ||
    !sourceTypes.includes(input.sourceType) ||
    typeof input.body !== 'string'
  ) {
    throw new BusinessError('invalid_input', 'Missing document metadata');
  }

  if (input.stableId !== undefined && !input.stableId.trim()) {
    throw new BusinessError('invalid_input', 'Empty stable source ID');
  }

  const url = canonicalUrl(input.url);
  const body = input.body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const contentHash = hashContent(body);
  const logicalKey = JSON.stringify([input.sourceId, input.stableId ?? url]);

  return {
    id: `doc_${hashContent(JSON.stringify([logicalKey, contentHash]))}`,
    logicalKey,
    sourceId: input.sourceId,
    canonicalUrl: url,
    title: input.title.trim(),
    sourceType: input.sourceType,
    publisher: input.publisher.trim(),
    publishedAt: input.publishedAt == null ? null : utcTimestamp(input.publishedAt),
    fetchedAt: utcTimestamp(input.fetchedAt),
    body,
    contentHash,
    previousVersionId: null,
    rawArchiveId: input.rawArchiveId ?? null,
    tags: [...new Set(input.tags ?? [])],
  };
}
