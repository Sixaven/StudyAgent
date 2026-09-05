import type { TaskScope, ToolCall } from '../contracts.js';

export interface RuntimeLimits {
  taskTimeoutMs: number;
  modelTimeoutMs: number;
  toolTimeoutMs: number;
  maxRounds: number;
  maxToolCalls: number;
  maxRepeatedCalls: number;
}
export const defaultLimits: Readonly<RuntimeLimits> = Object.freeze({
  taskTimeoutMs: 180_000,
  modelTimeoutMs: 60_000,
  toolTimeoutMs: 10_000,
  maxRounds: 8,
  maxToolCalls: 16,
  maxRepeatedCalls: 2,
});
export function resolveLimits(options: Partial<RuntimeLimits> = {}): RuntimeLimits {
  const limits = { ...defaultLimits, ...options };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
      throw new Error('Limits must be positive bounded integers');
    }
  }
  return limits;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(record[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'undefined';
}
export function repetitionKey(call: ToolCall, scope: TaskScope, stateVersion: number): string {
  // Request/call IDs describe transport attempts, not a change in business facts.
  return canonical({
    name: call.name,
    arguments: call.arguments,
    userId: scope.userId,
    sessionId: scope.sessionId,
    action: scope.action,
    stateVersion,
  });
}
/** Enforces a bound even when an adapter ignores cancellation; late results are discarded. */
export async function waitForModel<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(new Error('Model interrupted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
