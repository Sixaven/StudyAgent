import { randomUUID } from 'node:crypto';
import type { Clock } from '../shared/contracts.js';
import type { IngestionStore } from './ingestion-store.js';
import type { SourceAdapter } from './source-adapter.js';
import type { IngestionPipeline } from './pipeline.js';
import { IngestionError, safeReason, type SourceConfig, type SourceResult, type RunResult, type ItemResult } from './models.js';
import { withRetry, type Sleeper } from './retry-policy.js';
export interface RunOptions { readonly sourceId?: string; readonly itemKey?: string; readonly retryFailed?: boolean; readonly dueOnly?: boolean; readonly signal?: AbortSignal }
export class IngestionRunService {
  private readonly busy = new Set<string>();
  constructor(readonly sources: readonly SourceConfig[], private readonly adapters: Readonly<Record<'github' | 'feed', SourceAdapter>>, private readonly store: IngestionStore,
    private readonly pipeline: IngestionPipeline, private readonly clock: Clock, private readonly sleeper?: Sleeper) {}
  async run(options: RunOptions = {}): Promise<RunResult> {
    if (options.itemKey !== undefined && !options.sourceId) throw new IngestionError('source_required');
    const selected = this.sources.filter(s => s.enabled && (!options.sourceId || s.id === options.sourceId));
    if (options.sourceId && !selected.length) throw new IngestionError('source_not_found');
    if (options.itemKey !== undefined && !this.store.queue(options.sourceId!, options.itemKey).length) throw new IngestionError('item_not_found');
    const runId = randomUUID(), startedAt = this.clock.now(), results: SourceResult[] = [];
    this.store.startRun(runId, startedAt);
    for (const source of selected) {
      if (options.signal?.aborted) break;
      const state = this.store.state(source.id);
      if (state.nextRunAt && state.nextRunAt > this.clock.now() && options.dueOnly) continue;
      const result = await this.processSource(runId, source, options);
      this.store.saveSource(runId, result); results.push(result);
    }
    const result: RunResult = { runId, startedAt, finishedAt: this.clock.now(), sources: results };
    this.store.finishRun(result); return result;
  }
  private async processSource(runId: string, source: SourceConfig, options: RunOptions): Promise<SourceResult> {
    const start = Date.now(); let retries = 0, deferred: number | null = null, reason: string | null = null;
    const completed: ItemResult[] = [];
    const summary = (status: SourceResult['status']): SourceResult => ({ sourceId: source.id, status, candidates: completed.length,
      published: completed.filter(i => i.status === 'published').length, skipped: completed.filter(i => i.status === 'skipped').length,
      failed: completed.filter(i => i.status === 'failed').length, retries: retries + completed.reduce((n, i) => n + i.retries, 0), durationMs: Date.now() - start, reason,
      failureStage: completed.find(i => i.status === 'failed')?.stage ?? (reason ? 'discovery' : null) });
    if (this.busy.has(source.id)) return summary('busy');
    this.busy.add(source.id);
    try {
      let state = this.store.state(source.id);
      // Retry-After is a server instruction even for manual reruns.
      if (state.retryAfterAt && state.retryAfterAt > this.clock.now()) { reason = 'rate_limited'; return summary('deferred'); }
      const adapter = this.adapters[source.kind];
      let queue = [...this.store.queue(source.id, options.itemKey)].filter(i => options.itemKey !== undefined || options.retryFailed || i.status === 'pending');
      if (options.itemKey === undefined && queue.length < 50) {
        const since = state.windowStart ?? new Date(Date.parse(this.clock.now()) - 30 * 86400000).toISOString();
        try {
          const page = await withRetry(() => adapter.discover(source, state.cursor, since, options.signal), () => retries++, options.signal, this.sleeper);
          state = { cursor: page.nextCursor, windowStart: page.nextCursor ? since : null, nextRunAt: state.nextRunAt };
          this.store.discovered(runId, source.id, page.candidates, state);
          queue = [...new Map([...queue, ...this.store.queue(source.id).filter(i => i.status === 'pending')].map(i => [i.key, i])).values()];
        } catch (e) { reason = safeReason(e); if (e instanceof IngestionError) deferred = e.retryAfterMs; }
      }
      if (deferred === null) for (const item of queue.slice(0, 50)) {
        if (options.signal?.aborted) { reason = 'cancelled'; break; }
        const result = await this.pipeline.process(source, item, adapter, i => this.store.saveItem(runId, source.id, i), options.signal);
        this.store.saveItem(runId, source.id, result.deferMs !== null || result.item.reason === 'cancelled' ? { ...result.item, status: 'pending' } : result.item); completed.push(result.item);
        if (result.deferMs !== null) { deferred = result.deferMs; reason = result.item.reason; break; }
      }
      state = this.store.state(source.id);
      const pending = this.store.queue(source.id).some(i => i.status === 'pending');
      const delay = deferred ?? (state.cursor || pending ? 60000 : source.intervalMs);
      this.store.saveState(source.id, { ...state, retryAfterAt: deferred !== null ? new Date(Date.parse(this.clock.now()) + deferred).toISOString() : null,
        nextRunAt: new Date(Date.parse(this.clock.now()) + delay).toISOString() });
      return summary(deferred !== null ? 'deferred' : reason || completed.some(i => i.status === 'failed') ? 'failed' : 'completed');
    } catch (e) { reason = safeReason(e); return summary('failed'); }
    finally { this.busy.delete(source.id); }
  }
}
