import { utcTimestamp } from '../../shared/contracts.js';
import type {
  KnowledgePublication,
  KnowledgePublishPort,
  KnowledgePublishStore,
  PublicationResult,
} from '../ports/ports.js';
import { canonicalUrl, hashContent, sourceTypes } from '../processing/normalization.js';

export class PublishService implements KnowledgePublishPort {
  private readonly allowed: ReadonlySet<string>;

  constructor(
    private readonly store: KnowledgePublishStore,
    allowedSourceIds: readonly string[],
    private readonly minimumCharacters = 100,
  ) {
    this.allowed = new Set(allowedSourceIds);

    if (!Number.isSafeInteger(minimumCharacters) || minimumCharacters < 1) {
      throw new Error('Invalid minimum document length');
    }
  }

  publish(input: KnowledgePublication): PublicationResult {
    try {
      const d = input.document;

      if (!this.allowed.has(d.sourceId)) {
        throw new Error('source_not_allowed');
      }

      if (
        ![d.id, d.logicalKey, d.title, d.publisher].every(
          (v) => typeof v === 'string' && v.trim(),
        ) ||
        !sourceTypes.includes(d.sourceType)
      ) {
        throw new Error('invalid_metadata');
      }

      const identity: unknown = JSON.parse(d.logicalKey);

      if (
        !Array.isArray(identity) ||
        identity.length !== 2 ||
        identity[0] !== d.sourceId ||
        typeof identity[1] !== 'string' ||
        !identity[1].trim()
      ) {
        throw new Error('invalid_logical_key');
      }

      if (
        canonicalUrl(d.canonicalUrl) !== d.canonicalUrl ||
        hashContent(d.body) !== d.contentHash
      ) {
        throw new Error('invalid_content');
      }

      utcTimestamp(d.fetchedAt);

      if (d.publishedAt !== null) {
        utcTimestamp(d.publishedAt);
      }

      if (Array.from(d.body.replace(/\s/gu, '')).length < this.minimumCharacters) {
        throw new Error('too_short');
      }

      const points = Array.from(d.body);
      let end = 0;
      const ids = new Set<string>();

      if (!input.chunks.length) {
        throw new Error('missing_chunks');
      }

      for (const [i, c] of input.chunks.entries()) {
        const p = c.location;

        if (
          !c.id ||
          ids.has(c.id) ||
          c.documentVersionId !== d.id ||
          c.sequence !== i ||
          !Number.isSafeInteger(p.start) ||
          !Number.isSafeInteger(p.end) ||
          p.start < end ||
          p.end <= p.start ||
          p.end > points.length ||
          !Array.isArray(p.sectionPath) ||
          !p.sectionPath.every((s) => typeof s === 'string') ||
          !c.text.trim() ||
          points.slice(p.start, p.end).join('') !== c.text ||
          points.slice(end, p.start).join('').trim()
        ) {
          throw new Error('invalid_chunks');
        }

        ids.add(c.id);
        end = p.end;
      }

      if (points.slice(end).join('').trim()) {
        throw new Error('incomplete_chunks');
      }
    } catch (error) {
      const reasons = [
        'source_not_allowed',
        'invalid_metadata',
        'invalid_logical_key',
        'invalid_content',
        'too_short',
        'missing_chunks',
        'invalid_chunks',
        'incomplete_chunks',
      ];

      return {
        status: 'invalid_input',
        reason:
          error instanceof Error && reasons.includes(error.message)
            ? error.message
            : 'invalid_publication',
      };
    }

    try {
      return this.store.publishAtomically(input);
    } catch {
      return {
        status: 'unavailable',
        reason: 'storage_unavailable',
      };
    }
  }
}
