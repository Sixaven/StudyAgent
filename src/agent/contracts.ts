import type { JsonValue } from '../business/shared/contracts.js';

export class ModelProtocolError extends Error {}

export type TaskAction = 'start' | 'continue' | 'submit_answer' | 'resume' | 'interrupt';
export interface TaskScope {
  readonly userId: string;
  readonly sessionId: string;
  readonly requestId: string;
  readonly action: TaskAction;
}
export interface TaskInput {
  readonly taskId: string;
  readonly scope: TaskScope;
  readonly text: string;
  readonly facts?: BusinessFacts;
  readonly fragments?: readonly ContextFragment[];
}
export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
}
export interface ToolCallDelta {
  readonly index: number;
  readonly id?: string;
  readonly nameDelta?: string;
  readonly argumentsDelta?: string;
}
export type ModelAction =
  | { readonly kind: 'final'; readonly text: string }
  | { readonly kind: 'tools'; readonly calls: readonly ToolCall[] };
export type ToolStatus =
  | 'success'
  | 'invalid_input'
  | 'not_allowed'
  | 'not_found'
  | 'conflict'
  | 'unavailable'
  | 'timeout'
  | 'internal_error';
export type ToolResult =
  | { readonly status: 'success'; readonly data: JsonValue }
  | {
      readonly status: Exclude<ToolStatus, 'success'>;
      readonly reason: string;
      readonly field?: string;
      readonly hint?: string;
    };
export interface ToolExecutionObservation {
  readonly callId: string;
  readonly toolName: string;
  readonly round: number;
  readonly validation: 'passed' | 'rejected' | 'not_run';
  readonly result: ToolResult;
  readonly elapsedMs: number;
  readonly inputSummary: string;
  readonly outputSummary: string;
}
export interface ToolDescription {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonValue;
  readonly kind: 'read' | 'write';
}
export type TaskMessage =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'assistant'; readonly action: ModelAction }
  | { readonly role: 'tool'; readonly observation: ToolExecutionObservation };
export type TerminationReason =
  | 'completed'
  | 'cancelled'
  | 'model_error'
  | 'model_protocol_error'
  | 'round_limit'
  | 'runtime_error'
  | 'deadline'
  | 'model_timeout'
  | 'tool_limit'
  | 'repeated_call'
  | 'context_overflow'
  | 'incomplete'
  | 'no_evidence';
export interface RuntimeTaskState {
  readonly facts?: BusinessFacts;
  readonly input: TaskInput;
  readonly round: number;
  readonly messages: readonly TaskMessage[];
  readonly terminationReason: TerminationReason | null;
}
export interface ContextSnapshot {
  readonly facts?: BusinessFacts;
  readonly fragments?: readonly ContextFragment[];
  readonly budget?: ContextBudgetReport;
  readonly system: string;
  readonly messages: readonly TaskMessage[];
  readonly tools: readonly ToolDescription[];
}
export interface TaskResult {
  readonly taskId: string;
  readonly reason: TerminationReason;
  readonly text: string | null;
  readonly state: RuntimeTaskState;
}
export interface BusinessFacts {
  readonly scope: { readonly userId: string; readonly topicId: string; readonly sessionId: string };
  readonly stateVersion: number;
  readonly data: JsonValue;
}
export interface ContextFragment {
  readonly id: string;
  readonly source: 'history' | 'evidence';
  readonly data: JsonValue;
  readonly required?: boolean;
  readonly facts?: BusinessFacts;
}
export interface ContextBudgetReport {
  readonly estimatedBeforeTrimming?: number;
  readonly estimateUnit?: 'utf8_bytes_with_overhead' | 'estimator_units' | 'tokens';
  readonly tokenizer?: import('./context/counting/contracts.js').TokenizerIdentity;
  readonly componentsAreAdditive?: boolean;
  readonly estimatedBeforeEvidenceSelection?: number;
  readonly reservedOutput?: number;
  readonly reservedProtocol?: number;
  readonly estimatorKind?: 'utf8_bytes_conservative' | 'injected' | 'model_tokenizer';
  readonly components?: Readonly<Record<string, number>>;
  readonly componentsAreApproximate?: boolean;
  readonly evidenceSelection?: readonly EvidenceSelectionReport[];
  readonly estimatedInput: number;
  readonly inputLimit: number;
  readonly removed: readonly string[];
  readonly retained: readonly string[];
}
export interface EvidenceSelectionReport {
  readonly callId: string;
  readonly selected: string[];
  readonly skipped: { id: string; reason: 'item_too_large' | 'total_budget' | 'count_limit' }[];
}
export type AgentEvent =
  | {
      readonly type: 'model_request';
      readonly taskId: string;
      readonly round: number;
      readonly diagnostic: import('./context/diagnostics.js').ModelRequestDiagnostic;
    }
  | {
      readonly type: 'context_overflow';
      readonly taskId: string;
      readonly round: number;
      readonly budget: ContextBudgetReport;
    }
  | { readonly type: 'step_saved'; readonly taskId: string; readonly stepId: string }
  | {
      readonly type: 'model_delta';
      readonly taskId: string;
      readonly round: number;
      readonly text: string;
    }
  | {
      readonly type: 'context_built';
      readonly taskId: string;
      readonly round: number;
      readonly budget: ContextBudgetReport;
    }
  | {
      readonly type: 'tool_started';
      readonly taskId: string;
      readonly round: number;
      readonly callId: string;
      readonly toolName: string;
    }
  | { readonly type: 'task_started'; readonly taskId: string }
  | {
      readonly type: 'tool_finished';
      readonly taskId: string;
      readonly observation: ToolExecutionObservation;
    }
  | { readonly type: 'task_finished'; readonly taskId: string; readonly reason: TerminationReason };
export type EventSink = (event: AgentEvent) => void;
export type Model = (
  context: ContextSnapshot,
  signal: AbortSignal,
  onDelta?: (text: string) => void,
  onToolCallDelta?: (delta: ToolCallDelta) => void,
) => Promise<ModelAction>;
export type ContextBuilder = (
  state: RuntimeTaskState,
  tools: readonly ToolDescription[],
) => ContextSnapshot;

/** Freeze detached plain data so collaborators cannot mutate Runtime's history. */
export function freezeData<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      freezeData(child);
    }
    Object.freeze(value);
  }
  return value;
}
