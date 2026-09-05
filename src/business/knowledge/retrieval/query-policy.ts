import { BusinessError, utcTimestamp, type Clock } from '../../shared/contracts.js';
import type { KnowledgeQuery, KnowledgeFilter, QueryMetadata } from '../domain/results.js';
import { sourceTypes } from '../processing/normalization.js';
import { aliasVersion, queryTerms } from './term-aliases.js';

export interface PreparedQuery extends QueryMetadata {
  readonly count: number;
}

export function prepareQuery(input: KnowledgeQuery, clock: Clock): PreparedQuery {
  const invalid = () => {
    throw new BusinessError('invalid_input', 'Invalid knowledge query');
  };

  if (
    !input ||
    typeof input.requestId !== 'string' ||
    !input.requestId.trim() ||
    typeof input.query !== 'string' ||
    Array.from(input.query).length > 500 ||
    !['learning', 'question', 'practice_feedback', 'news'].includes(input.intent) ||
    (input.intent !== 'news' && !input.query.trim())
  ) {
    invalid();
  }

  const count = input.count ?? (input.intent === 'news' ? 5 : 3);

  if (!Number.isInteger(count) || count < 1 || count > (input.intent === 'news' ? 10 : 5)) {
    invalid();
  }

  const extra = input.supplementalTerms ?? [];

  if (
    !Array.isArray(extra) ||
    extra.length > 3 ||
    extra.some((s) => typeof s !== 'string' || !s.trim() || Array.from(s).length > 64)
  ) {
    invalid();
  }

  if (
    input.filter !== undefined &&
    (!input.filter || typeof input.filter !== 'object' || Array.isArray(input.filter))
  ) {
    invalid();
  }

  let filter: KnowledgeFilter = {
    ...input.filter,
  };

  if (
    filter.sourceTypes !== undefined &&
    (!Array.isArray(filter.sourceTypes) ||
      !filter.sourceTypes.length ||
      filter.sourceTypes.some((s) => !sourceTypes.includes(s)))
  ) {
    invalid();
  }

  if (filter.from !== undefined) {
    utcTimestamp(filter.from);
  }

  if (filter.to !== undefined) {
    utcTimestamp(filter.to);
  }

  if (input.intent === 'news' && !filter.from && !filter.to) {
    const now = clock.now();

    filter = {
      ...filter,
      from: utcTimestamp(new Date(Date.parse(now) - 30 * 86400000).toISOString()),
      to: now,
    };
  }

  if (filter.from && filter.to && filter.from > filter.to) {
    invalid();
  }

  return {
    count,
    terms: queryTerms(input.query, extra),
    filter,
    strategyVersion: `fts-v1/${aliasVersion}`,
  };
}
