import { utcTimestamp, type UtcTimestamp } from '../../shared/contracts.js';
import type { EvaluationSummary } from './evaluation.js';
import type { MasteryLevel } from '../domain/models.js';

export interface ReviewDecision {
  readonly dueAt: UtcTimestamp;
  readonly reason: string;
  readonly preservePending: boolean;
}

export function decideReview(input: {
  level: MasteryLevel;
  evaluation: EvaluationSummary;
  completedAt: UtcTimestamp;
  hasPreviousCompletion: boolean;
  pendingDueAt: UtcTimestamp | null;
}): ReviewDecision {
  utcTimestamp(input.completedAt);

  const { evaluation } = input;

  if (evaluation.count === 0 && input.hasPreviousCompletion && input.pendingDueAt !== null) {
    return {
      dueAt: input.pendingDueAt,
      reason: 'no_evaluation_still_due',
      preservePending: true,
    };
  }

  const days =
    evaluation.count === 0 || evaluation.needsConsolidation ? 1 : [1, 2, 5, 10, 21][input.level]!;
  let reason: string;

  if (evaluation.count === 0) {
    reason = 'no_evaluation';
  } else if (evaluation.needsConsolidation) {
    reason = 'consolidation';
  } else {
    reason = `mastery_level_${input.level}`;
  }

  const millisecondsPerDay = 86_400_000;
  const dueTimestamp = Date.parse(input.completedAt) + days * millisecondsPerDay;

  return {
    dueAt: utcTimestamp(new Date(dueTimestamp).toISOString()),
    reason,
    preservePending: false,
  };
}
