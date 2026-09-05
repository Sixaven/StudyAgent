import { BusinessError } from '../../../shared/contracts.js';
import type { CompletionResult, ReviewTask } from '../../domain/models.js';
import type { SessionActionInput } from '../session/session-service.js';
import { summarizeEvaluations } from '../../policies/evaluation.js';
import { decideMastery } from '../../policies/mastery-policy.js';
import { decideReview } from '../../policies/review-policy.js';
import { finishReview } from './review-service.js';
import {
  executeOperation,
  now,
  requireSession,
  type LearningDependencies,
} from '../service-support.js';

export class CompletionService {
  constructor(private readonly dependencies: LearningDependencies) {}

  complete(input: SessionActionInput): CompletionResult {
    return executeOperation(
      this.dependencies.store,
      {
        userId: input.userId,
        resourceId: input.sessionId,
        action: 'complete_session',
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const session = requireSession(transaction, input.userId, input.sessionId);
        const existing = transaction.getCompletion(input.userId, input.sessionId);

        if (existing) {
          return existing;
        }

        if (session.status !== 'in_progress') {
          throw new BusinessError('conflict', 'Only an active session can be completed');
        }

        const steps = transaction.listSteps(input.userId, input.sessionId);

        if (steps.some((step) => step.status === 'awaiting_answer')) {
          throw new BusinessError('conflict', 'An answer is still required');
        }

        const at = now(this.dependencies);
        const evaluation = summarizeEvaluations(steps);
        const before = transaction.getMastery(session)?.level ?? 0;
        const mastery = decideMastery(before, evaluation);
        const pending = transaction.getPendingReview(session);
        const review = decideReview({
          level: mastery.level,
          evaluation,
          completedAt: at,
          hasPreviousCompletion: transaction.hasCompletedSession(session),
          pendingDueAt: pending?.dueAt ?? null,
        });

        transaction.setMastery({
          userId: session.userId,
          topicId: session.topicId,
          level: mastery.level,
          lastLearnedAt: at,
          updatedAt: at,
        });

        if (mastery.level !== before) {
          transaction.appendMasteryChange({
            id: this.dependencies.ids.next(),
            userId: session.userId,
            topicId: session.topicId,
            sessionId: session.id,
            before,
            after: mastery.level,
            evaluationSummary: JSON.stringify({
              ...evaluation,
              reason: mastery.reason,
            }),
            createdAt: at,
          });
        }

        const completingLinkedReview =
          pending?.linkedSessionId === session.id && pending.id === session.reviewTaskId;
        let nextReview: ReviewTask;

        if (pending && review.preservePending && !completingLinkedReview) {
          nextReview = pending;
        } else {
          if (pending) {
            finishReview(
              transaction,
              pending,
              completingLinkedReview ? 'completed' : 'superseded',
              session.id,
              at,
              this.dependencies.ids.next(),
            );
          }

          nextReview = {
            id: this.dependencies.ids.next(),
            userId: session.userId,
            topicId: session.topicId,
            dueAt: review.dueAt,
            reason: review.reason,
            createdBySessionId: session.id,
            linkedSessionId: null,
            status: 'pending',
            createdAt: at,
          };
          transaction.insertReview(nextReview);
        }

        if (
          !transaction.replaceSession(
            {
              ...session,
              status: 'completed',
              endedAt: at,
              version: session.version + 1,
            },
            session.version,
          )
        ) {
          throw new BusinessError('conflict', 'Session changed during completion');
        }

        const result: CompletionResult = {
          sessionId: session.id,
          levelBefore: before,
          levelAfter: mastery.level,
          reviewTaskId: nextReview.id,
          reviewDueAt: nextReview.dueAt,
          completedAt: at,
          stateVersion: transaction.incrementStateVersion(session),
        };

        transaction.saveCompletion(session.userId, result);

        return result;
      },
    );
  }
}
