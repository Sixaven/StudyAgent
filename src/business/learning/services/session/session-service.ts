import { BusinessError } from '../../../shared/contracts.js';
import type { LearningSession } from '../../domain/models.js';
import type { LearningTransaction } from '../../ports/learning-store.js';
import type { TopicService } from '../topic-service.js';
import {
  executeOperation,
  now,
  requireSession,
  requireText,
  updateSession,
  type LearningDependencies,
} from '../service-support.js';
import { transition } from '../../domain/session-state.js';

export interface StartSessionInput {
  userId: string;
  topicId: string;
  originalRequest: string;
  availableMinutes: number;
  goal: string;
  operationId: string;
}

export interface SessionActionInput {
  userId: string;
  sessionId: string;
  operationId: string;
}

export class SessionService {
  constructor(
    private readonly dependencies: LearningDependencies,
    private readonly topics: TopicService,
  ) {}

  start(input: StartSessionInput): LearningSession {
    return executeOperation(
      this.dependencies.store,
      {
        userId: input.userId,
        resourceId: input.topicId,
        action: 'start_session',
        operationId: input.operationId,
      },
      input,
      (transaction) => this.startInTransaction(transaction, input),
    );
  }

  /** For review orchestration; caller already owns the transaction. */
  startInTransaction(
    transaction: LearningTransaction,
    input: StartSessionInput,
    reviewTaskId: string | null = null,
  ): LearningSession {
    requireText(input.originalRequest, 'originalRequest');
    requireText(input.goal, 'goal');

    if (!Number.isInteger(input.availableMinutes) || input.availableMinutes <= 0) {
      throw new BusinessError('invalid_input', 'availableMinutes must be a positive integer');
    }

    this.topics.get(input.topicId);

    const pending = transaction.getPendingReview(input);

    if (reviewTaskId !== null && (!pending || pending.id !== reviewTaskId)) {
      throw new BusinessError('conflict', 'Review task is no longer pending');
    }

    if (pending?.linkedSessionId) {
      const linked = requireSession(transaction, input.userId, pending.linkedSessionId);

      if (linked.status !== 'completed') {
        return linked;
      }
    }

    const session: LearningSession = {
      id: this.dependencies.ids.next(),
      userId: input.userId,
      topicId: input.topicId,
      originalRequest: input.originalRequest,
      availableMinutes: input.availableMinutes,
      goal: input.goal,
      trigger: reviewTaskId === null ? 'learning' : 'review',
      reviewTaskId,
      status: 'in_progress',
      startedAt: now(this.dependencies),
      endedAt: null,
      version: 1,
    };

    transaction.insertSession(session);

    if (
      reviewTaskId &&
      pending &&
      !transaction.replacePendingReview({
        ...pending,
        linkedSessionId: session.id,
      })
    ) {
      throw new BusinessError('conflict', 'Review task changed');
    }

    transaction.incrementStateVersion(session);

    return session;
  }

  interrupt(input: SessionActionInput): LearningSession {
    return this.change(input, 'interrupt');
  }

  fail(input: SessionActionInput): LearningSession {
    return this.change(input, 'fail');
  }

  resume(input: SessionActionInput): LearningSession {
    return this.change(input, 'resume');
  }

  private change(
    input: SessionActionInput,
    action: 'interrupt' | 'fail' | 'resume',
  ): LearningSession {
    return executeOperation(
      this.dependencies.store,
      {
        userId: input.userId,
        resourceId: input.sessionId,
        action,
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const session = requireSession(transaction, input.userId, input.sessionId);
        const status = transition(
          session.status,
          action,
          transaction.listSteps(input.userId, input.sessionId),
        );

        return status === session.status ? session : updateSession(transaction, session, status);
      },
    );
  }
}
