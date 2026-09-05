import { IngestionError, type Candidate, type SourceConfig } from '../domain/models.js';
import { allowsArticle } from '../domain/source-registry.js';

export function candidateReason(source: SourceConfig, candidate: Candidate): string | null {
  if (!source.enabled || !allowsArticle(source, candidate.url)) {
    return 'source_not_allowed';
  }

  if (!candidate.stableId.trim() || !candidate.title.trim()) {
    return 'invalid_metadata';
  }

  if (source.keywords.length) {
    const text = `${candidate.title} ${candidate.summary}`.toLowerCase();

    if (
      !source.keywords.some((k) =>
        new RegExp(
          `(?:^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`,
          'u',
        ).test(text),
      )
    ) {
      return 'outside_topic_scope';
    }
  }

  return null;
}

export function checkBody(body: string, minimum = 100): void {
  if (Array.from(body.replace(/\s/gu, '')).length < minimum) {
    throw new IngestionError('too_short');
  }
}
