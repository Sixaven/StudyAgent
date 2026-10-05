import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExecutionObservation, ExecutionObserver, ObservationScope } from './contracts.js';
interface ActiveObservation {
  scope: ObservationScope;
  observer: ExecutionObserver;
  modelMode: 'script' | 'real';
}
const executionScope = new AsyncLocalStorage<ActiveObservation>();
export function withExecutionObservation<T>(
  scope: ObservationScope,
  observer: ExecutionObserver | undefined,
  action: () => T,
  modelMode: 'script' | 'real' = 'script',
): T {
  if (!observer) {
    return action();
  }
  return executionScope.run({ scope, observer, modelMode }, action);
}
export function observeExecution(record: ExecutionObservation): void {
  const active = executionScope.getStore();
  if (!active) {
    return;
  }
  try {
    const pending = active.observer(structuredClone(active.scope), structuredClone(record));
    if (pending) {
      void Promise.resolve(pending).catch(() => {});
    }
  } catch {
    /* observation never changes facts */
  }
}

export function isRealModelObservation(): boolean {
  return executionScope.getStore()?.modelMode === 'real';
}

export function hasExecutionObserver(): boolean {
  return executionScope.getStore() !== undefined;
}
