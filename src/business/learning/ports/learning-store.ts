import type { JsonValue, PageRequest, UserTopicScope } from '../../shared/contracts.js';
import type {
  CompletionResult,
  LearningSession,
  LearningStep,
  MasteryChange,
  ReviewHistory,
  ReviewTask,
  TopicMastery,
} from '../domain/models.js';

export interface OperationScope {
  readonly userId: string;
  readonly resourceId: string;
  readonly action: string;
  readonly operationId: string;
}

export interface OperationRecord {
  readonly scope: OperationScope;
  readonly inputFingerprint: string;
  readonly result: JsonValue;
}

export interface LearningReader {
  getSession(userId: string, sessionId: string): LearningSession | null;
  getStep(userId: string, sessionId: string, stepId: string): LearningStep | null;
  listSteps(userId: string, sessionId: string): readonly LearningStep[];
  listSessions(scope: UserTopicScope, page: PageRequest): readonly LearningSession[];
  hasCompletedSession(scope: UserTopicScope): boolean;
  getMastery(scope: UserTopicScope): TopicMastery | null;
  getReviewTask(userId: string, taskId: string): ReviewTask | null;
  getPendingReview(scope: UserTopicScope): ReviewTask | null;
  listPendingReviews(userId: string, page: PageRequest): readonly ReviewTask[];
  listReviewHistory(scope: UserTopicScope, page: PageRequest): readonly ReviewHistory[];
  getReviewTermination(userId: string, reviewTaskId: string): ReviewHistory | null;
  listMasteryChanges(scope: UserTopicScope, page: PageRequest): readonly MasteryChange[];
  getCompletion(userId: string, sessionId: string): CompletionResult | null;
  getOperation(scope: OperationScope): OperationRecord | null;
  getStateVersion(scope: UserTopicScope): number;
}

/** Synchronous transaction scope; no model/network awaits. */
export interface LearningTransaction extends LearningReader {
  insertSession(session: LearningSession): void;
  replaceSession(session: LearningSession, expectedVersion: number): boolean;
  insertStep(userId: string, step: LearningStep): void;
  replaceUnansweredStep(userId: string, step: LearningStep): boolean;
  setMastery(mastery: TopicMastery): void;
  appendMasteryChange(change: MasteryChange): void;
  insertReview(task: ReviewTask): void;
  replacePendingReview(task: ReviewTask): boolean;
  appendReviewHistory(history: ReviewHistory): void;
  saveCompletion(userId: string, result: CompletionResult): void;
  saveOperation(record: OperationRecord): void;
  incrementStateVersion(scope: UserTopicScope): number;
}

export interface LearningStore extends LearningReader {
  transaction<T>(
    work: (store: LearningTransaction) => T extends PromiseLike<unknown> ? never : T,
  ): T;
}
