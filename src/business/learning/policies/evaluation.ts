import { BusinessError } from '../../shared/contracts.js';
import type { AssessmentLevel, Evaluation, LearningStep } from '../domain/models.js';

export function validateAssessmentLevel(value: number): asserts value is AssessmentLevel {
  if (!Number.isInteger(value) || value < 1 || value > 4) {
    throw new BusinessError('invalid_input', 'Assessment level must be 1..4');
  }
}

export function validateEvaluation(value: Evaluation): void {
  if (
    !value ||
    !['correct', 'partial', 'incorrect'].includes(value.result) ||
    typeof value.feedback !== 'string' ||
    !value.feedback.trim()
  ) {
    throw new BusinessError('invalid_input', 'Expected a valid evaluation with feedback');
  }
}

export interface EvaluationSummary {
  readonly count: number;
  readonly highestCorrectLevel: AssessmentLevel | null;
  readonly needsConsolidation: boolean;
}

export function summarizeEvaluations(steps: readonly LearningStep[]): EvaluationSummary {
  let count = 0;
  let highestCorrectLevel: AssessmentLevel | null = null;
  let needsConsolidation = false;

  for (const step of steps) {
    if (step.kind !== 'question' && step.kind !== 'practice') {
      continue;
    }

    validateAssessmentLevel(step.assessmentLevel);

    if (step.status !== 'completed') {
      continue;
    }

    validateEvaluation(step.submission.evaluation);
    count++;

    if (step.submission.evaluation.result === 'correct') {
      highestCorrectLevel = Math.max(
        highestCorrectLevel ?? 0,
        step.assessmentLevel,
      ) as AssessmentLevel;
    } else {
      needsConsolidation = true;
    }
  }

  return {
    count,
    highestCorrectLevel,
    needsConsolidation,
  };
}
