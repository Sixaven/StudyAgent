import { BusinessError } from '../../shared/contracts.js';
import type { LearningStep, SessionStatus } from './models.js';

export function restoredStatus(steps: readonly LearningStep[]): SessionStatus {
  return steps.some((step) => step.status === 'awaiting_answer')
    ? 'awaiting_answer'
    : 'in_progress';
}

export function transition(
  status: SessionStatus,
  action: 'interrupt' | 'fail' | 'resume',
  steps: readonly LearningStep[],
): SessionStatus {
  if (status === 'completed') {
    if (action === 'resume') {
      return status;
    }

    throw new BusinessError('conflict', 'Completed sessions are read-only');
  }

  if (action === 'resume') {
    return restoredStatus(steps);
  }

  if (action === 'interrupt' && status === 'interrupted') {
    return status;
  }

  if (action === 'fail' && status === 'failed') {
    return status;
  }

  if (status !== 'in_progress' && status !== 'awaiting_answer') {
    throw new BusinessError('conflict', 'Resume the session before changing its state');
  }

  return action === 'interrupt' ? 'interrupted' : 'failed';
}
