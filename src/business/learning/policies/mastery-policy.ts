import { BusinessError } from '../../shared/contracts.js';
import type { EvaluationSummary } from './evaluation.js';
import type { MasteryLevel } from '../domain/models.js';

export function decideMastery(
  current: MasteryLevel,
  evaluation: EvaluationSummary,
): {
  level: MasteryLevel;
  reason: string;
} {
  if (!Number.isInteger(current) || current < 0 || current > 4) {
    throw new BusinessError('invalid_input', 'Invalid mastery level');
  }

  const level =
    evaluation.highestCorrectLevel === null
      ? current
      : (Math.max(current, Math.min(current + 1, evaluation.highestCorrectLevel)) as MasteryLevel);

  return {
    level,
    reason: level > current ? 'correct_evidence_for_next_level' : 'mastery_unchanged',
  };
}
