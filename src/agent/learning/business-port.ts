import type {
  ContextService,
  TopicService,
  SessionService,
  StepService,
  CompletionService,
} from '../../business/learning/index.js';
import type { KnowledgeQueryPort } from '../../business/knowledge/index.js';

/** Reuse actual business signatures; never give the Agent management or close(). */
export interface AgentBusinessPort {
  readonly topics: Pick<TopicService, 'resolve' | 'list' | 'get'>;
  readonly sessions: Pick<SessionService, 'start' | 'resume' | 'interrupt' | 'fail'>;
  readonly steps: Pick<StepService, 'append' | 'submit'>;
  readonly completion: Pick<CompletionService, 'complete'>;
  readonly context: Pick<ContextService, 'getSession' | 'getSubmission' | 'getHistory'>;
  readonly knowledge: KnowledgeQueryPort;
}
export type LearningSnapshot = ReturnType<ContextService['getSession']>;
