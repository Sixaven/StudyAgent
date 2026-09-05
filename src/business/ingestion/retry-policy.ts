import { setTimeout as wait } from 'node:timers/promises';
import { IngestionError } from './models.js';
export type Sleeper = (ms: number, signal?: AbortSignal) => Promise<void>;
export const sleep: Sleeper = async (ms, signal) => { await wait(ms, undefined, signal ? { signal } : {}); };
export async function withRetry<T>(work: () => Promise<T>, onRetry: () => void, signal?: AbortSignal, sleeper: Sleeper = sleep): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new IngestionError('cancelled');
    try { return await work(); }
    catch (e) {
      if (signal?.aborted) throw new IngestionError('cancelled');
      if (!(e instanceof IngestionError) || !e.transient || attempt >= 2 || (e.retryAfterMs ?? 0) > 60000) throw e;
      const delay = e.retryAfterMs ?? (attempt === 0 ? 1000 : 3000);
      onRetry();
      try { await sleeper(delay, signal); } catch { throw new IngestionError('cancelled'); }
    }
  }
}
