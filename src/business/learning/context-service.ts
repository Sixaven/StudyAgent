import { BusinessError, type PageRequest, type UserTopicScope } from '../shared/contracts.js';
import type { LearningStore } from './learning-store.js';
import { requireSession, requireText } from './service-support.js';

export class ContextService {
  constructor(private readonly store: LearningStore) {}
  /** Saved snapshots remain readable after the source current version changes. */
  getReferences(userId: string, sessionId: string, page: { offset: number; limit: number }) {
    const result = this.getSteps(userId, sessionId, page);
    return { scope: result.scope, stateVersion: result.stateVersion,
      steps: result.steps.map(step => ({ stepId: step.id, sequence: step.sequence, references: structuredClone(step.references) })) };
  }
  getSession(userId: string, sessionId: string) {
    return this.store.transaction(tx => {
      const session = requireSession(tx, userId, sessionId);
      const steps = tx.listSteps(userId, sessionId);
      return {
        scope: { userId, topicId: session.topicId, sessionId }, stateVersion: tx.getStateVersion(session), session,
        currentStep: steps.find(s => s.status === 'awaiting_answer') ?? steps.at(-1) ?? null,
        nextSequence: steps.length, mastery: tx.getMastery(session), pendingReview: tx.getPendingReview(session),
        completion: tx.getCompletion(userId, sessionId),
      };
    });
  }
  getSubmission(userId: string, sessionId: string, stepId: string) {
    requireText(stepId, 'stepId');
    return this.store.transaction(tx => {
      requireSession(tx, userId, sessionId);
      const step = tx.getStep(userId, sessionId, stepId);
      return step && (step.kind === 'question' || step.kind === 'practice') && step.status === 'completed' ? step.submission : null;
    });
  }
  getSteps(userId: string, sessionId: string, page: { offset: number; limit: number }) {
    if (!Number.isInteger(page.offset) || page.offset < 0 || !Number.isInteger(page.limit) || page.limit < 1 || page.limit > 100) throw new BusinessError('invalid_input', 'Expected offset >= 0 and limit 1..100');
    return this.store.transaction(tx => { const session = requireSession(tx, userId, sessionId); return { scope: { userId, topicId: session.topicId, sessionId }, stateVersion: tx.getStateVersion(session), steps: tx.listSteps(userId, sessionId).slice(page.offset, page.offset + page.limit) }; });
  }
  getProfile(scope: UserTopicScope, page: PageRequest = { limit: 20 }) {
    requireText(scope.userId, 'userId'); requireText(scope.topicId, 'topicId');
    return this.store.transaction(tx => ({
      scope, stateVersion: tx.getStateVersion(scope), mastery: tx.getMastery(scope), pendingReview: tx.getPendingReview(scope),
      sessions: tx.listSessions(scope, page), masteryChanges: tx.listMasteryChanges(scope, page), reviewHistory: tx.listReviewHistory(scope, page),
    }));
  }
  pendingReviews(userId: string, page: PageRequest = { limit: 20 }) { requireText(userId, 'userId'); return this.store.listPendingReviews(userId, page); }
  getHistory(scope: UserTopicScope, kind: 'sessions' | 'mastery' | 'reviews', page: PageRequest = { limit: 20 }) {
    requireText(scope.userId, 'userId'); requireText(scope.topicId, 'topicId');
    if (!['sessions', 'mastery', 'reviews'].includes(kind)) throw new BusinessError('invalid_input', 'Invalid history kind');
    return this.store.transaction(tx => ({ scope, stateVersion: tx.getStateVersion(scope), kind,
      records: kind === 'sessions' ? tx.listSessions(scope, page) : kind === 'mastery' ? tx.listMasteryChanges(scope, page) : tx.listReviewHistory(scope, page),
    }));
  }
}
