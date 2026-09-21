import type { ContextBudgetReport } from '../contracts.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BudgetInput } from './budget.js';

export interface ModelRequestDiagnostic {
  outcome: 'checked' | 'overflow' | 'usage' | 'provider_error';
  rejectionSource: 'local' | 'provider' | null;
  budget: ContextBudgetReport;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number } | null;
}

interface ModelCallScope {
  budget?: BudgetInput | undefined;
  diagnostic?: (record: ModelRequestDiagnostic) => void;
  requestBudget?: ContextBudgetReport;
}

// The SDK invokes fetch internally. Async scope carries per-call accounting through
// both engine paths without putting callbacks or private metadata in model messages.
export const modelCallScope = new AsyncLocalStorage<ModelCallScope>();

export function withModelCall<T>(scope: ModelCallScope, action: () => T): T {
  return modelCallScope.run(scope, action);
}

export function emitModelDiagnostic(record: ModelRequestDiagnostic): void {
  try {
    modelCallScope.getStore()?.diagnostic?.(structuredClone(record));
  } catch {
    // Diagnostic failures must never retry a model request.
  }
}

export class ModelContextOverflow extends Error {
  constructor(readonly source: 'local' | 'provider') {
    super('Model context exceeds input budget');
  }
}

/** Compatible SDKs can wrap fetch errors as connection errors. */
export function modelContextOverflow(error: unknown): ModelContextOverflow | null {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    if (error instanceof ModelContextOverflow) {
      return error;
    }
    seen.add(error);
    error = error.cause;
  }
  return null;
}

export interface ContextDiagnostic {
  requestId: string;
  taskId: string;
  runtimeTaskId: string | null;
  stage: 'route' | 'learning' | 'follow_up';
  round: number;
  engine: string;
  model: string | null;
  outcome: 'built' | ModelRequestDiagnostic['outcome'];
  rejectionSource: 'local' | 'provider' | null;
  usage?: ModelRequestDiagnostic['usage'];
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
