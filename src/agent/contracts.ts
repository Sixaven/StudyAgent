import type { JsonValue } from '../business/shared/contracts.js';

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
}
export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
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
  | { readonly status: Exclude<ToolStatus, 'success'>; readonly reason: string };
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
  | 'runtime_error';
export interface RuntimeTaskState {
  readonly input: TaskInput;
  readonly round: number;
  readonly messages: readonly TaskMessage[];
  readonly terminationReason: TerminationReason | null;
}
export interface ContextSnapshot {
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
export type AgentEvent =
  | { readonly type: 'task_started'; readonly taskId: string }
  | {
      readonly type: 'tool_finished';
      readonly taskId: string;
      readonly observation: ToolExecutionObservation;
    }
  | { readonly type: 'task_finished'; readonly taskId: string; readonly reason: TerminationReason };
export type EventSink = (event: AgentEvent) => void;
export type Model = (context: ContextSnapshot, signal: AbortSignal) => Promise<ModelAction>;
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
