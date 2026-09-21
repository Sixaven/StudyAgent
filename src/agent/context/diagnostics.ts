import type { ContextBudgetReport } from '../contracts.js';

export interface ContextDiagnostic {
  requestId: string;
  taskId: string;
  runtimeTaskId: string | null;
  stage: 'route' | 'learning' | 'follow_up';
  round: number;
  engine: string;
  model: string | null;
  outcome: 'built' | 'overflow';
  rejectionSource: 'local' | null;
  budget: ContextBudgetReport;
}
export type ContextDiagnosticSink = (diagnostic: ContextDiagnostic) => void | Promise<void>;

/** Observability is best effort; neither synchronous nor async sink failures affect facts. */
export function emitContextDiagnostic(
  sink: ContextDiagnosticSink | undefined,
  diagnostic: ContextDiagnostic,
): void {
  if (!sink) {
    return;
  }
  try {
    const result = sink(structuredClone(diagnostic));
    if (result) {
      void Promise.resolve(result).catch(() => {});
    }
  } catch {
    // A log failure must not change task state or trigger another model call.
  }
}
