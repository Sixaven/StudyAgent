import { randomUUID } from 'node:crypto';
import {
  observeExecution,
  isRealModelObservation,
  hasExecutionObserver,
} from '../observability/scope.js';
import type { ContextSnapshot } from '../contracts.js';
import type { ContextBudgetReport } from '../contracts.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BudgetInput } from './budget.js';

export interface ModelRequestDiagnostic {
  outcome: 'checked' | 'overflow' | 'usage' | 'provider_error';
  rejectionSource: 'local' | 'provider' | null;
  budget: ContextBudgetReport;
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
}

interface ModelCallScope {
  callId?: string;
  context?: ContextSnapshot;
  stage?: 'route' | 'learning' | 'follow_up';
  round?: number;
  signal?: AbortSignal;
  captureScriptContext?: boolean;
  budget?: BudgetInput | undefined;
  diagnostic?: (record: ModelRequestDiagnostic) => void;
  requestBudget?: ContextBudgetReport;
}

// The SDK invokes fetch internally. Async scope carries per-call accounting through
// both engine paths without putting callbacks or private metadata in model messages.
export const modelCallScope = new AsyncLocalStorage<ModelCallScope>();

export function withModelCall<T>(scope: ModelCallScope, action: () => T): T {
  if (scope.callId || !hasExecutionObserver()) {
    return modelCallScope.run(scope, action);
  }
  const callId = randomUUID();
  scope.callId = callId;
  const started = performance.now();
  const stage = scope.stage ?? 'learning';
  observeExecution({
    kind: 'model_started',
    callId,
    stage,
    round: scope.round ?? 1,
    occurredAt: new Date().toISOString(),
    ...(scope.context ? { context: scope.context } : {}),
  });
  let finished = false;
  const aborted = () => finish(new Error('cancelled'));
  const finish = (error?: unknown) => {
    if (finished) {
      return;
    }
    finished = true;
    scope.signal?.removeEventListener('abort', aborted);
    const overflow = modelContextOverflow(error);
    let status: 'succeeded' | 'failed' | 'cancelled' | 'rejected' = 'succeeded';
    if (overflow) {
      status = 'rejected';
    } else if (scope.signal?.aborted) {
      status = 'cancelled';
    } else if (error) {
      status = 'failed';
    }
    observeExecution({
      kind: 'model_finished',
      callId,
      occurredAt: new Date().toISOString(),
      elapsedMs: Math.max(0, performance.now() - started),
      status,
      rejectionSource: overflow?.source ?? null,
    });
  };
  scope.signal?.addEventListener('abort', aborted, { once: true });
  return modelCallScope.run(scope, () => {
    try {
      if (scope.context && scope.captureScriptContext !== false) {
        emitModelInput('script_context', scope.context, true);
      }
      const result = action();
      if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
        return Promise.resolve(result).then(
          (value) => {
            finish();
            return value;
          },
          (error) => {
            finish(error);
            throw error;
          },
        ) as T;
      }
      finish();
      return result;
    } catch (error) {
      finish(error);
      throw error;
    }
  });
}

export function emitModelDiagnostic(record: ModelRequestDiagnostic): void {
  const current = modelCallScope.getStore();
  if (current?.callId) {
    observeExecution({ kind: 'model_diagnostic', callId: current.callId, diagnostic: record });
  }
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

/** Receives constructed input only; observers cannot retain SDK instances in execution state. */
export function emitModelInput(
  source: 'provider_request' | 'script_context',
  input: unknown,
  submitted: boolean,
): void {
  if (source === 'script_context' && isRealModelObservation()) {
    return;
  }
  const scope = modelCallScope.getStore();
  if (scope?.callId) {
    observeExecution({ kind: 'model_input', callId: scope.callId, source, input, submitted });
  }
}
