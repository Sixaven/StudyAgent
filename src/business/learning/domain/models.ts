import type { UserTopicScope, UtcTimestamp } from '../../shared/contracts.js';
import type { Evidence } from '../../knowledge/domain/models.js';

export type MasteryLevel = 0 | 1 | 2 | 3 | 4;

export type AssessmentLevel = Exclude<MasteryLevel, 0>;

export type SessionStatus =
  | 'in_progress'
  | 'awaiting_answer'
  | 'interrupted'
  | 'failed'
  | 'completed';

export interface Topic {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly parentId: string | null;
}

export interface LearningSession extends UserTopicScope {
  readonly id: string;
  readonly originalRequest: string;
  readonly availableMinutes: number;
  readonly goal: string;
  readonly trigger: 'learning' | 'review';
  readonly reviewTaskId: string | null;
  readonly status: SessionStatus;
  readonly startedAt: UtcTimestamp;
  readonly endedAt: UtcTimestamp | null;
  readonly version: number;
}

export interface Evaluation {
  readonly result: 'correct' | 'partial' | 'incorrect';
  readonly feedback: string;
}

export interface AnswerSubmission {
  readonly answer: string;
  readonly evaluation: Evaluation;
  readonly submittedAt: UtcTimestamp;
}

interface StepBase {
  readonly id: string;
  readonly sessionId: string;
  readonly sequence: number;
  readonly content: string;
  readonly references: readonly Evidence[];
  readonly createdAt: UtcTimestamp;
}

export type LearningStep = StepBase &
  (
    | {
        readonly kind: 'explanation' | 'feedback' | 'summary';
        readonly status: 'completed';
      }
    | ({
        readonly kind: 'question' | 'practice';
        readonly assessmentLevel: AssessmentLevel;
      } & (
        | {
            readonly status: 'awaiting_answer';
            readonly submission: null;
          }
        | {
            readonly status: 'completed';
            readonly submission: AnswerSubmission;
          }
      ))
  );

export interface TopicMastery extends UserTopicScope {
  readonly level: MasteryLevel;
  readonly lastLearnedAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface MasteryChange extends UserTopicScope {
  readonly id: string;
  readonly sessionId: string;
  readonly before: MasteryLevel;
  readonly after: MasteryLevel;
  readonly evaluationSummary: string;
  readonly createdAt: UtcTimestamp;
}

export interface ReviewTask extends UserTopicScope {
  readonly id: string;
  readonly dueAt: UtcTimestamp;
  readonly reason: string;
  readonly createdBySessionId: string;
  readonly linkedSessionId: string | null;
  readonly status: 'pending' | 'completed' | 'cancelled';
  readonly createdAt: UtcTimestamp;
}

export interface ReviewHistory extends UserTopicScope {
  readonly id: string;
  readonly reviewTaskId: string;
  readonly sessionId: string | null;
  readonly reason: 'completed' | 'user_skipped' | 'superseded';
  readonly originalDueAt: UtcTimestamp;
  readonly completedAt: UtcTimestamp | null;
  readonly recordedAt: UtcTimestamp;
}

export interface CompletionResult {
  readonly sessionId: string;
  readonly levelBefore: MasteryLevel;
  readonly levelAfter: MasteryLevel;
  readonly reviewTaskId: string | null;
  readonly reviewDueAt: UtcTimestamp | null;
  readonly completedAt: UtcTimestamp;
  readonly stateVersion: number;
}
