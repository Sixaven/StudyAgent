import { BusinessError, type UtcTimestamp } from '../../../shared/contracts.js';
import type { LearningTransaction } from '../../ports/learning-store.js';
import type { LearningSession, ReviewHistory, ReviewTask } from '../../domain/models.js';
import type { SessionService, StartSessionInput } from '../session/session-service.js';
import {
  executeOperation,
  now,
  requireSession,
  updateSession,
  type LearningDependencies,
} from '../service-support.js';

export function finishReview(
  transaction: LearningTransaction,
  task: ReviewTask,
  reason: ReviewHistory['reason'],
  sessionId: string | null,
  at: UtcTimestamp,
  historyId: string,
): ReviewTask {
  const finished: ReviewTask = {
    ...task,
    status: reason === 'completed' ? 'completed' : 'cancelled',
  };

  if (!transaction.replacePendingReview(finished)) {
    throw new BusinessError('conflict', 'Review task is no longer pending');
  }

  transaction.appendReviewHistory({
    id: historyId,
    userId: task.userId,
    topicId: task.topicId,
    reviewTaskId: task.id,
    sessionId,
    reason,
    originalDueAt: task.dueAt,
    completedAt: reason === 'completed' ? at : null,
    recordedAt: at,
  });

  return finished;
}

export class ReviewService {
  constructor(
    private readonly dependencies: LearningDependencies,
    private readonly sessions: SessionService,
  ) {}

  start(
    input: Omit<StartSessionInput, 'topicId'> & {
      reviewTaskId: string;
    },
  ): LearningSession {
    return executeOperation(
      this.dependencies.store,
      {
        userId: input.userId,
        resourceId: input.reviewTaskId,
        action: 'start_review',
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const task = transaction.getReviewTask(input.userId, input.reviewTaskId);

        if (!task) {
          throw new BusinessError('not_found', 'Review task not found');
        }

        if (task.status !== 'pending') {
          throw new BusinessError('conflict', 'Review task is no longer pending');
        }

        return this.sessions.startInTransaction(
          transaction,
          {
            ...input,
            topicId: task.topicId,
          },
          task.id,
        );
      },
    );
  }

  skip(input: { userId: string; reviewTaskId: string; operationId: string }): ReviewTask {
    return executeOperation(
      this.dependencies.store,
      {
        userId: input.userId,
        resourceId: input.reviewTaskId,
        action: 'skip_review',
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const task = transaction.getReviewTask(input.userId, input.reviewTaskId);

        if (!task) {
          throw new BusinessError('not_found', 'Review task not found');
        }

        if (task.status !== 'pending') {
          // A repeated skip with a new operation ID must not add history or a new task.
          const history = transaction.getReviewTermination(input.userId, task.id);

          if (history?.reason === 'user_skipped') {
            return task;
          }

          throw new BusinessError('conflict', 'Review task is no longer pending');
        }

        if (task.linkedSessionId) {
          const session = requireSession(transaction, input.userId, task.linkedSessionId);

          if (session.status === 'in_progress' || session.status === 'awaiting_answer') {
            updateSession(transaction, session, 'interrupted');
          }
        }

        const result = finishReview(
          transaction,
          task,
          'user_skipped',
          task.linkedSessionId,
          now(this.dependencies),
          this.dependencies.ids.next(),
        );

        transaction.incrementStateVersion(task);

        return result;
      },
    );
  }
}
