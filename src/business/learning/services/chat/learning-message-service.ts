import { BusinessError } from '../../../shared/contracts.js';
import {
  operationArtifact,
  type ChatMessage,
  type ChatScope,
  type MessageOrigin,
  type ArtifactKey,
} from '../../domain/chat.js';
import type { LearningSession, LearningStep } from '../../domain/models.js';
import type { LearningWork } from '../../ports/learning-unit-of-work.js';
import { canonical, requireSession, requireText } from '../service-support.js';
import {
  StepService,
  type AppendStepInput,
  type SubmitAnswerInput,
} from '../session/step-service.js';
import { MessageService, localOrigin, messageOrigin } from './message-service.js';

interface ChatWriteContext {
  chatId: string;
  requestId?: string;
  taskId?: string;
  draftId?: string;
  acceptedUserMessageId?: string;
}

export type AppendChatStepInput = AppendStepInput & ChatWriteContext;
export type SubmitChatEvaluationInput = Omit<SubmitAnswerInput, 'answer'> &
  ChatWriteContext & { acceptedUserMessageId: string };

export class LearningMessageService {
  constructor(
    private readonly messages: MessageService,
    private readonly steps: StepService,
  ) {}

  appendStep(input: AppendChatStepInput) {
    return this.messages.unit.run((work) => {
      const { chatId, requestId, taskId, draftId, acceptedUserMessageId, ...learningInput } = input;
      const origin = messageOrigin(input);
      const operation = operationArtifact({
        userId: input.userId,
        resourceId: input.sessionId,
        action: 'append_step',
        operationId: input.operationId,
      });
      requireText(input.operationId, 'operationId');
      const messageOperation = canonical(['learning', operation, origin.requestId, origin.taskId]);
      return this.messages.operation(work, input, messageOperation, input, () => {
        if (acceptedUserMessageId !== undefined) {
          this.requireUserMessage(work, input, acceptedUserMessageId);
        }
        this.rejectDuplicateFeedback(work, learningInput);
        const step = this.steps.appendInTransaction(work.learning, learningInput);
        const saved = this.projectSavedStep(work, input, step, origin, operation);
        if (acceptedUserMessageId !== undefined) {
          const userMessage = this.messages.requireMessage(work, input, acceptedUserMessageId);
          this.messages.linkContext(work, input, userMessage.id, {
            sessionId: step.sessionId,
            stepId: step.id,
          });
          this.messages.correlate(work, input, userMessage.id, origin, 'referenced', operation);
          saved.push(userMessage);
        }
        return this.result(work, input, step, saved);
      });
    });
  }

  submitEvaluation(input: SubmitChatEvaluationInput) {
    return this.messages.unit.run((work) => {
      const { chatId, requestId, taskId, draftId, acceptedUserMessageId, ...target } = input;
      const message = this.requireUserMessage(work, input, acceptedUserMessageId);
      const operation = operationArtifact({
        userId: input.userId,
        resourceId: input.stepId,
        action: 'submit_answer',
        operationId: input.operationId,
      });
      const origin = messageOrigin(input);
      requireText(input.operationId, 'operationId');
      // Retrying an external task can reuse the unchanged business operation while
      // establishing new artifact links. The old learning fingerprint still applies.
      const messageOperation = canonical(['learning', operation, origin.requestId, origin.taskId]);
      return this.messages.operation(work, input, messageOperation, input, () => {
        const linkedAnswers = work.chat
          .getLinks(input, message.id)
          .filter((link) => link.kind === 'answer');
        if (
          linkedAnswers.some(
            (link) => link.stepId !== input.stepId || link.sessionId !== input.sessionId,
          )
        ) {
          throw new BusinessError('conflict', 'Accepted message already answers a different step');
        }
        const step = this.steps.submitInTransaction(work.learning, {
          ...target,
          answer: message.content,
        });
        const saved = this.projectSavedStep(work, input, step, origin, operation, message);
        return this.result(work, input, step, saved);
      });
    });
  }

  /** Legacy signatures remain valid; only the chat-aware API promises accept-before-evaluate. */
  append(input: AppendStepInput): LearningStep {
    return this.messages.unit.run((work) => {
      const chat = this.messages.getOrCreateInTransaction(work, input.userId);
      const scope = { userId: input.userId, chatId: chat.id };
      this.rejectDuplicateFeedback(work, input);
      const step = this.steps.appendInTransaction(work.learning, input);
      this.projectSession(
        work,
        scope,
        requireSession(work.learning, input.userId, input.sessionId),
        localOrigin,
      );
      this.projectSavedStep(
        work,
        scope,
        step,
        localOrigin,
        operationArtifact({
          userId: input.userId,
          resourceId: input.sessionId,
          action: 'append_step',
          operationId: input.operationId,
        }),
      );
      return step;
    });
  }

  submit(input: SubmitAnswerInput): LearningStep {
    return this.messages.unit.run((work) => {
      const chat = this.messages.getOrCreateInTransaction(work, input.userId);
      const scope = { userId: input.userId, chatId: chat.id };
      const step = this.steps.submitInTransaction(work.learning, input);
      this.projectSession(
        work,
        scope,
        requireSession(work.learning, input.userId, input.sessionId),
        localOrigin,
      );
      this.projectSavedStep(
        work,
        scope,
        step,
        localOrigin,
        operationArtifact({
          userId: input.userId,
          resourceId: input.stepId,
          action: 'submit_answer',
          operationId: input.operationId,
        }),
      );
      return step;
    });
  }

  private requireUserMessage(work: LearningWork, scope: ChatScope, id: string): ChatMessage {
    const message = this.messages.requireMessage(work, scope, id);
    if (message.role !== 'user') {
      throw new BusinessError('invalid_input', 'An accepted user message is required');
    }
    return message;
  }

  private rejectDuplicateFeedback(work: LearningWork, input: AppendStepInput): void {
    if (
      input.kind !== 'feedback' ||
      work.learning.getOperation({
        userId: input.userId,
        resourceId: input.sessionId,
        action: 'append_step',
        operationId: input.operationId,
      })
    ) {
      return;
    }
    const last = work.learning.listSteps(input.userId, input.sessionId).at(-1);
    if (
      last &&
      (last.kind === 'question' || last.kind === 'practice') &&
      last.status === 'completed' &&
      last.submission.evaluation.feedback === input.content
    ) {
      throw new BusinessError('conflict', 'Evaluation feedback already has a formal message');
    }
  }

  private result(work: LearningWork, scope: ChatScope, step: LearningStep, saved: ChatMessage[]) {
    const session = requireSession(work.learning, scope.userId, step.sessionId);
    const messages = [...new Map(saved.map((message) => [message.id, message])).values()].sort(
      (left, right) => left.sequence - right.sequence,
    );
    return {
      step,
      messages,
      chatVersion: this.messages.requireChat(work, scope).version,
      stateVersion: work.learning.getStateVersion(session),
    };
  }

  projectSession(
    work: LearningWork,
    scope: ChatScope,
    session: LearningSession,
    origin: MessageOrigin,
  ): ChatMessage {
    return this.messages.saveFact(
      work,
      scope,
      canonical(['session', session.id]),
      {
        role: 'user',
        format: 'plain',
        content: session.originalRequest,
        createdAt: session.startedAt,
        references: [],
        origin,
      },
      { sessionId: session.id, stepId: null, kind: 'context' },
    ).message;
  }

  /** Also used during one-time legacy backfill; it never changes learning facts. */
  projectSavedStep(
    work: LearningWork,
    scope: ChatScope,
    step: LearningStep,
    origin: MessageOrigin,
    operation?: ArtifactKey,
    accepted?: ChatMessage,
  ): ChatMessage[] {
    const projected = this.messages.saveFact(
      work,
      scope,
      canonical(['step', step.id]),
      {
        role: 'assistant',
        format: 'markdown',
        content: step.content,
        createdAt: step.createdAt,
        references: step.references,
        origin,
      },
      { sessionId: step.sessionId, stepId: step.id, kind: 'step' },
    );
    const saved = [projected.message];
    this.messages.correlate(
      work,
      scope,
      projected.message.id,
      origin,
      projected.created ? 'created' : 'referenced',
      operation,
    );

    if ((step.kind !== 'question' && step.kind !== 'practice') || step.status !== 'completed') {
      return saved;
    }
    const source = canonical(['answer', step.id]);
    let answer = work.chat.getBySource(scope, source);
    let createdAnswer = false;
    if (answer === null && accepted) {
      work.chat.bindSource(scope, accepted.id, source);
      answer = accepted;
    }
    if (answer === null) {
      const projection = this.messages.saveFact(
        work,
        scope,
        source,
        {
          role: 'user',
          format: 'plain',
          content: step.submission.answer,
          createdAt: step.submission.submittedAt,
          references: [],
          origin,
        },
        { sessionId: step.sessionId, stepId: step.id, kind: 'answer' },
      );
      answer = projection.message;
      createdAnswer = projection.created;
    }
    work.chat.insertLink(scope, {
      messageId: answer.id,
      sessionId: step.sessionId,
      stepId: step.id,
      kind: 'answer',
    });
    this.messages.correlate(
      work,
      scope,
      answer.id,
      origin,
      createdAnswer ? 'created' : 'referenced',
      operation,
    );
    saved.push(answer);
    if (accepted) {
      work.chat.insertLink(scope, {
        messageId: accepted.id,
        sessionId: step.sessionId,
        stepId: step.id,
        kind: 'answer',
      });
      this.messages.correlate(work, scope, accepted.id, origin, 'referenced', operation);
      saved.push(accepted);
    }

    const feedback = this.messages.saveFact(
      work,
      scope,
      canonical(['evaluation', step.id]),
      {
        role: 'assistant',
        format: 'markdown',
        content: step.submission.evaluation.feedback,
        createdAt: step.submission.submittedAt,
        references: [],
        origin,
      },
      { sessionId: step.sessionId, stepId: step.id, kind: 'evaluation' },
    );
    this.messages.correlate(
      work,
      scope,
      feedback.message.id,
      origin,
      feedback.created ? 'created' : 'referenced',
      operation,
    );
    saved.push(feedback.message);
    return saved;
  }
}
