import { BusinessError, utcTimestamp } from '../../../shared/contracts.js';
import type { Evidence } from '../../../knowledge/domain/models.js';
import type { ReferenceValidator } from '../../../knowledge/services/reference-service.js';
import type { AssessmentLevel, Evaluation, LearningStep } from '../../domain/models.js';
import type { LearningTransaction } from '../../ports/learning-store.js';
import { validateAssessmentLevel, validateEvaluation } from '../../policies/evaluation.js';
import {
  executeOperationInTransaction,
  now,
  requireSession,
  requireText,
  updateSession,
  type LearningDependencies,
} from '../service-support.js';

type StepContent =
  | {
      kind: 'explanation' | 'feedback' | 'summary';
    }
  | {
      kind: 'question' | 'practice';
      assessmentLevel: AssessmentLevel;
    };

export type AppendStepInput = StepContent & {
  userId: string;
  sessionId: string;
  operationId: string;
  sequence: number;
  content: string;
  references: readonly Evidence[];
};

export interface SubmitAnswerInput {
  userId: string;
  sessionId: string;
  stepId: string;
  operationId: string;
  answer: string;
  evaluation: Evaluation;
}

export function validateReferences(references: readonly Evidence[]): void {
  if (!Array.isArray(references)) {
    throw new BusinessError('invalid_input', 'references must be an array');
  }

  for (const e of references) {
    if (!e || !e.location) {
      throw new BusinessError('invalid_input', 'Invalid reference');
    }

    for (const key of ['documentVersionId', 'chunkId', 'text', 'title', 'originalUrl'] as const) {
      requireText(e[key], key);
    }

    if (
      !['official_release', 'official_documentation', 'official_blog', 'paper_abstract'].includes(
        e.sourceType,
      )
    ) {
      throw new BusinessError('invalid_input', 'Invalid source type');
    }

    let url: URL;

    try {
      url = new URL(e.originalUrl);
    } catch {
      throw new BusinessError('invalid_input', 'Invalid source URL');
    }

    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new BusinessError('invalid_input', 'Invalid source URL');
    }

    if (e.publishedAt !== null) {
      utcTimestamp(e.publishedAt);
    }

    const loc = e.location;

    if (
      !Number.isInteger(loc.start) ||
      !Number.isInteger(loc.end) ||
      loc.start < 0 ||
      loc.end <= loc.start ||
      !Array.isArray(loc.sectionPath) ||
      loc.sectionPath.some((p: unknown) => typeof p !== 'string') ||
      (loc.anchor !== undefined && typeof loc.anchor !== 'string')
    ) {
      throw new BusinessError('invalid_input', 'Invalid reference location');
    }
  }
}

export class StepService {
  constructor(
    private readonly dependencies: LearningDependencies,
    private readonly references?: ReferenceValidator,
    private readonly writer?: Pick<StepService, 'append' | 'submit'>,
  ) {}

  append(input: AppendStepInput): LearningStep {
    if (this.writer) {
      return this.writer.append(input);
    }
    return this.dependencies.store.transaction((transaction) =>
      this.appendInTransaction(transaction, input),
    );
  }

  appendInTransaction(transaction: LearningTransaction, input: AppendStepInput): LearningStep {
    return executeOperationInTransaction(
      transaction,
      {
        userId: input.userId,
        resourceId: input.sessionId,
        action: 'append_step',
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const session = requireSession(transaction, input.userId, input.sessionId);

        if (session.status !== 'in_progress') {
          throw new BusinessError('conflict', 'Session is not ready for a new step');
        }

        requireText(input.content, 'content');
        validateReferences(input.references);

        if (input.references.length > 5) {
          throw new BusinessError('invalid_input', 'At most five references per step');
        }

        for (const reference of input.references) {
          this.references?.validate(reference);
        }

        if (!['explanation', 'feedback', 'summary', 'question', 'practice'].includes(input.kind)) {
          throw new BusinessError('invalid_input', 'Invalid step kind');
        }

        const steps = transaction.listSteps(input.userId, input.sessionId);

        if (!Number.isInteger(input.sequence) || input.sequence !== steps.length) {
          throw new BusinessError('conflict', 'Unexpected step sequence');
        }

        const base = {
          id: this.dependencies.ids.next(),
          sessionId: session.id,
          sequence: input.sequence,
          content: input.content,
          references: structuredClone(input.references),
          createdAt: now(this.dependencies),
        };
        let step: LearningStep;

        if (input.kind === 'question' || input.kind === 'practice') {
          validateAssessmentLevel(input.assessmentLevel);
          step = {
            ...base,
            kind: input.kind,
            assessmentLevel: input.assessmentLevel,
            status: 'awaiting_answer',
            submission: null,
          };
        } else {
          step = {
            ...base,
            kind: input.kind,
            status: 'completed',
          };
        }

        transaction.insertStep(input.userId, step);
        updateSession(
          transaction,
          session,
          step.status === 'awaiting_answer' ? 'awaiting_answer' : 'in_progress',
        );

        return step;
      },
    );
  }

  submit(input: SubmitAnswerInput): LearningStep {
    if (this.writer) {
      return this.writer.submit(input);
    }
    return this.dependencies.store.transaction((transaction) =>
      this.submitInTransaction(transaction, input),
    );
  }

  submitInTransaction(transaction: LearningTransaction, input: SubmitAnswerInput): LearningStep {
    return executeOperationInTransaction(
      transaction,
      {
        userId: input.userId,
        resourceId: input.stepId,
        action: 'submit_answer',
        operationId: input.operationId,
      },
      input,
      (transaction) => {
        const session = requireSession(transaction, input.userId, input.sessionId);
        const step = transaction.getStep(input.userId, input.sessionId, input.stepId);

        if (!step) {
          throw new BusinessError('not_found', 'Learning step not found');
        }

        if (step.kind !== 'question' && step.kind !== 'practice') {
          throw new BusinessError('conflict', 'This step does not accept answers');
        }

        requireText(input.answer, 'answer');

        if (step.status === 'completed') {
          if (step.submission.answer !== input.answer) {
            throw new BusinessError('conflict', 'A different answer has already been submitted');
          }

          return step;
        }

        if (session.status !== 'awaiting_answer') {
          throw new BusinessError('conflict', 'Session is not awaiting an answer');
        }

        validateEvaluation(input.evaluation);

        const completed: LearningStep = {
          ...step,
          status: 'completed',
          submission: {
            answer: input.answer,
            evaluation: structuredClone(input.evaluation),
            submittedAt: now(this.dependencies),
          },
        };

        if (!transaction.replaceUnansweredStep(input.userId, completed)) {
          throw new BusinessError('conflict', 'Answer already submitted');
        }

        updateSession(transaction, session, 'in_progress');

        return completed;
      },
    );
  }
}
