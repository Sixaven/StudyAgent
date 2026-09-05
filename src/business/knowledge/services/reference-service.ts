import { BusinessError } from '../../shared/contracts.js';
import type { Evidence } from '../domain/models.js';
import type { KnowledgeReadStore } from '../ports/ports.js';
import { evidenceFrom } from '../retrieval/evidence.js';

export interface ReferenceValidator {
  validate(reference: Evidence): void;
}

/** Validate immutable historical evidence, never the current version pointer. */
export class ReferenceService implements ReferenceValidator {
  constructor(private readonly store: Pick<KnowledgeReadStore, 'getVersion' | 'getChunks'>) {}

  validate(reference: Evidence): void {
    const document = this.store.getVersion(reference.documentVersionId);
    const chunk =
      document && this.store.getChunks(document.id).find((c) => c.id === reference.chunkId);

    if (!document || !chunk) {
      throw new BusinessError('invalid_input', 'Unknown evidence version or chunk');
    }

    const expected = evidenceFrom({
      document,
      chunk,
      score: 0,
    });

    for (const key of ['text', 'title', 'sourceType', 'publishedAt', 'originalUrl'] as const) {
      if (reference[key] !== expected[key]) {
        throw new BusinessError('invalid_input', 'Evidence does not match published source');
      }
    }

    const a = reference.location;
    const b = expected.location;

    if (
      a.start !== b.start ||
      a.end !== b.end ||
      a.anchor !== b.anchor ||
      JSON.stringify(a.sectionPath) !== JSON.stringify(b.sectionPath)
    ) {
      throw new BusinessError('invalid_input', 'Evidence location does not match published source');
    }
  }
}
