import type { AgentEvent, ContextSnapshot } from '../contracts.js';
import type { ModelRequestDiagnostic } from '../context/diagnostics.js';
export type ObservationStage = 'route' | 'learning' | 'follow_up' | 'settlement';
export interface ObservationScope {
  userId: string;
  chatId: string;
  taskId: string;
}
export type ExecutionObservation =
  | {
      kind: 'model_input';
      callId: string;
      source: 'provider_request' | 'script_context';
      submitted: boolean;
      input: unknown;
    }
  | { kind: 'agent'; event: AgentEvent }
  | {
      kind: 'execution_started' | 'route_resolved' | 'message_saved' | 'task_finished';
      summary: string;
    }
  | {
      kind: 'model_started';
      callId: string;
      stage: Exclude<ObservationStage, 'settlement'>;
      round: number;
      context?: ContextSnapshot;
      occurredAt: string;
    }
  | {
      kind: 'model_finished';
      callId: string;
      status: 'succeeded' | 'failed' | 'cancelled' | 'rejected';
      rejectionSource: 'local' | 'provider' | null;
      elapsedMs: number;
      occurredAt: string;
    }
  | { kind: 'model_diagnostic'; callId: string; diagnostic: ModelRequestDiagnostic };
export type ExecutionObserver = (
  scope: ObservationScope,
  record: ExecutionObservation,
) => void | Promise<void>;
