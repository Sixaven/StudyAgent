import { BusinessError, type UtcTimestamp } from '../shared/contracts.js';
import type { LearningTransaction } from './learning-store.js';
import type { LearningSession, ReviewHistory, ReviewTask } from './models.js';
import type { SessionService, StartSessionInput } from './session-service.js';
import { executeOperation, now, requireSession, updateSession, type LearningDependencies } from './service-support.js';

export function finishReview(tx: LearningTransaction, task: ReviewTask, reason: ReviewHistory['reason'], sessionId: string | null, at: UtcTimestamp, historyId: string): ReviewTask {
  const finished: ReviewTask = { ...task, status: reason === 'completed' ? 'completed' : 'cancelled' };
  if (!tx.replacePendingReview(finished)) throw new BusinessError('conflict', 'Review task is no longer pending');
  tx.appendReviewHistory({ id: historyId, userId: task.userId, topicId: task.topicId, reviewTaskId: task.id, sessionId, reason, originalDueAt: task.dueAt, completedAt: reason === 'completed' ? at : null, recordedAt: at });
  return finished;
}
export class ReviewService {
  constructor(private readonly deps: LearningDependencies, private readonly sessions: SessionService) {}
  start(input: Omit<StartSessionInput, 'topicId'> & { reviewTaskId: string }): LearningSession {
    return executeOperation(this.deps.store, { userId: input.userId, resourceId: input.reviewTaskId, action: 'start_review', operationId: input.operationId }, input, tx => {
      const task = tx.getReviewTask(input.userId, input.reviewTaskId);
      if (!task) throw new BusinessError('not_found', 'Review task not found');
      if (task.status !== 'pending') throw new BusinessError('conflict', 'Review task is no longer pending');
      return this.sessions.startInTransaction(tx, { ...input, topicId: task.topicId }, task.id);
    });
  }
  skip(input: { userId: string; reviewTaskId: string; operationId: string }): ReviewTask {
    return executeOperation(this.deps.store, { userId: input.userId, resourceId: input.reviewTaskId, action: 'skip_review', operationId: input.operationId }, input, tx => {
      const task = tx.getReviewTask(input.userId, input.reviewTaskId);
      if (!task) throw new BusinessError('not_found', 'Review task not found');
      if (task.status !== 'pending') {
        // A repeated skip with a new operation ID must not add history or a new task.
        const history = tx.getReviewTermination(input.userId, task.id);
        if (history?.reason === 'user_skipped') return task;
        throw new BusinessError('conflict', 'Review task is no longer pending');
      }
      if (task.linkedSessionId) {
        const session = requireSession(tx, input.userId, task.linkedSessionId);
        if (session.status === 'in_progress' || session.status === 'awaiting_answer') updateSession(tx, session, 'interrupted');
      }
      const result = finishReview(tx, task, 'user_skipped', task.linkedSessionId, now(this.deps), this.deps.ids.next());
      tx.incrementStateVersion(task);
      return result;
    });
  }
}
