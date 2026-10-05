import type { LearningTransaction } from '../ports/learning-store.js';
import { BusinessError, type PageRequest, type UserTopicScope } from '../../shared/contracts.js';
import type { LearningStore } from '../ports/learning-store.js';
import { requireSession, requireText } from './service-support.js';

export class ContextService {
  constructor(private readonly store: LearningStore) {}

  /** Saved snapshots remain readable after the source current version changes. */
  getReferences(
    userId: string,
    sessionId: string,
    page: {
      offset: number;
      limit: number;
    },
  ) {
    const result = this.getSteps(userId, sessionId, page);

    return {
      scope: result.scope,
      stateVersion: result.stateVersion,
      steps: result.steps.map((step) => ({
        stepId: step.id,
        sequence: step.sequence,
        references: structuredClone(step.references),
      })),
    };
  }

  getSession(userId: string, sessionId: string) {
    return this.store.transaction((transaction) =>
      this.getSessionInTransaction(transaction, userId, sessionId),
    );
  }

  getSessionInTransaction(transaction: LearningTransaction, userId: string, sessionId: string) {
    const session = requireSession(transaction, userId, sessionId);
    const steps = transaction.listSteps(userId, sessionId);

    return {
      scope: {
        userId,
        topicId: session.topicId,
        sessionId,
      },
      stateVersion: transaction.getStateVersion(session),
      session,
      currentStep: steps.find((step) => step.status === 'awaiting_answer') ?? steps.at(-1) ?? null,
      nextSequence: steps.length,
      mastery: transaction.getMastery(session),
      pendingReview: transaction.getPendingReview(session),
      completion: transaction.getCompletion(userId, sessionId),
    };
  }

  getSubmission(userId: string, sessionId: string, stepId: string) {
    requireText(stepId, 'stepId');

    return this.store.transaction((transaction) => {
      requireSession(transaction, userId, sessionId);

      const step = transaction.getStep(userId, sessionId, stepId);

      return step &&
        (step.kind === 'question' || step.kind === 'practice') &&
        step.status === 'completed'
        ? step.submission
        : null;
    });
  }

  getSteps(
    userId: string,
    sessionId: string,
    page: {
      offset: number;
      limit: number;
    },
  ) {
    if (
      !Number.isInteger(page.offset) ||
      page.offset < 0 ||
      !Number.isInteger(page.limit) ||
      page.limit < 1 ||
      page.limit > 100
    ) {
      throw new BusinessError('invalid_input', 'Expected offset >= 0 and limit 1..100');
    }

    return this.store.transaction((transaction) => {
      const session = requireSession(transaction, userId, sessionId);

      return {
        scope: {
          userId,
          topicId: session.topicId,
          sessionId,
        },
        stateVersion: transaction.getStateVersion(session),
        steps: transaction
          .listSteps(userId, sessionId)
          .slice(page.offset, page.offset + page.limit),
      };
    });
  }

  getProfile(
    scope: UserTopicScope,
    page: PageRequest = {
      limit: 20,
    },
  ) {
    requireText(scope.userId, 'userId');
    requireText(scope.topicId, 'topicId');

    return this.store.transaction((transaction) => ({
      scope,
      stateVersion: transaction.getStateVersion(scope),
      mastery: transaction.getMastery(scope),
      pendingReview: transaction.getPendingReview(scope),
      sessions: transaction.listSessions(scope, page),
      masteryChanges: transaction.listMasteryChanges(scope, page),
      reviewHistory: transaction.listReviewHistory(scope, page),
    }));
  }

  pendingReviews(
    userId: string,
    page: PageRequest = {
      limit: 20,
    },
  ) {
    requireText(userId, 'userId');

    return this.store.listPendingReviews(userId, page);
  }

  getHistory(
    scope: UserTopicScope,
    kind: 'sessions' | 'mastery' | 'reviews',
    page: PageRequest = {
      limit: 20,
    },
  ) {
    requireText(scope.userId, 'userId');
    requireText(scope.topicId, 'topicId');

    if (!['sessions', 'mastery', 'reviews'].includes(kind)) {
      throw new BusinessError('invalid_input', 'Invalid history kind');
    }

    return this.store.transaction((transaction) => {
      const stateVersion = transaction.getStateVersion(scope);
      let records:
        | ReturnType<typeof transaction.listSessions>
        | ReturnType<typeof transaction.listMasteryChanges>
        | ReturnType<typeof transaction.listReviewHistory>;

      if (kind === 'sessions') {
        records = transaction.listSessions(scope, page);
      } else if (kind === 'mastery') {
        records = transaction.listMasteryChanges(scope, page);
      } else {
        records = transaction.listReviewHistory(scope, page);
      }

      return { scope, stateVersion, kind, records };
    });
  }
}
