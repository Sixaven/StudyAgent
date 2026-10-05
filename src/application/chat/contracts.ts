import type { JsonValue } from '../../business/shared/contracts.js';

export type RequestKind = 'send' | 'retry' | 'stop';
export type TaskStatus = 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled';
export type TaskOutcome = 'reply' | 'display' | 'needs_clarification' | 'no_evidence';
export type ProgressPhase = 'processing' | 'searching' | 'saving';

export interface PublicError {
  code: string;
  message: string;
  details?: { existingTaskId?: string };
}

export class ChatApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: PublicError['details'],
  ) {
    super(message);
  }
}

/** Safe execution failures shared by adapters without exposing provider error text. */
export class ChatExecutionError extends Error {
  constructor(
    readonly code:
      | 'route_protocol_error'
      | 'model_protocol_error'
      | 'model_error'
      | 'model_timeout'
      | 'context_overflow',
  ) {
    super(code);
  }
}

export type ClarificationReason =
  | 'intent_unclear'
  | 'missing_topic'
  | 'topic_not_found'
  | 'topic_ambiguous'
  | 'action_conflict';

/** Stored only after the application has validated the model's proposed intent. */
export interface ResolvedChatAction {
  action: 'start' | 'continue' | 'submit_answer' | 'follow_up' | 'switch_topic' | 'clarify';
  sessionId: string | null;
  stepId: string | null;
  topic: string | null;
  availableMinutes: number | null;
  goal: string | null;
  defaultMinutes?: boolean;
  clarificationReason?: ClarificationReason;
  pendingAction?: Exclude<ResolvedChatAction['action'], 'clarify'>;
  /** Standalone, validated retrieval description; absent in older persisted actions. */
  followUpQuery?: string | null;
}

export interface ExternalTask {
  userId: string;
  chatId: string;
  taskId: string;
  requestId: string;
  kind: 'send' | 'retry';
  userMessageId: string;
  parentTaskId: string | null;
  runtimeTaskId: string | null;
  action: ResolvedChatAction | null;
  revision: number;
  status: TaskStatus;
  outcome: TaskOutcome | null;
  runtimeReason: string | null;
  reason: string | null;
  error: PublicError | null;
  canRetry: boolean;
  artifactMessageIds?: readonly string[];
  createdAt: string;
  updatedAt: string;
}

export interface RequestInput {
  userId: string;
  chatId: string;
  requestId: string;
  kind: RequestKind;
  method: 'POST';
  path: string;
  body: JsonValue;
  taskId: string;
  createdAt: string;
}

export interface RequestRecord extends RequestInput {
  fingerprint: string;
}

export interface ChatExecutionPointer {
  latestTaskId: string | null;
  currentSessionId: string | null;
}

export function isActiveStatus(status: TaskStatus): boolean {
  return status === 'running' || status === 'stopping';
}

export interface ChatWriteIdentity {
  requestId: string;
  expectedChatId: string;
}
