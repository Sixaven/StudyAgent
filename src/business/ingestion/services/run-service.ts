import { randomUUID } from 'node:crypto';
import type { Clock } from '../../shared/contracts.js';
import type { IngestionStore } from '../ports/ingestion-store.js';
import type { SourceAdapter } from '../ports/source-adapter.js';
import type { IngestionPipeline } from './pipeline.js';
import {
  IngestionError,
  safeReason,
  type SourceConfig,
  type SourceResult,
  type RunResult,
  type ItemResult,
} from '../domain/models.js';
import { withRetry, type Sleeper } from '../policies/retry-policy.js';

export interface RunOptions {
  readonly sourceId?: string;
  readonly itemKey?: string;
  readonly retryFailed?: boolean;
  readonly dueOnly?: boolean;
  readonly signal?: AbortSignal;
}

export class IngestionRunService {
  private readonly busy = new Set<string>();

  constructor(
    readonly sources: readonly SourceConfig[],
    private readonly adapters: Readonly<
      Record<'github' | 'feed', SourceAdapter> & { documents?: SourceAdapter }
    >,
    private readonly store: IngestionStore,
    private readonly pipeline: IngestionPipeline,
    private readonly clock: Clock,
    private readonly sleeper?: Sleeper,
  ) {}

  async run(options: RunOptions = {}): Promise<RunResult> {
    if (options.itemKey !== undefined && !options.sourceId) {
      throw new IngestionError('source_required');
    }

    const selected = this.sources.filter(
      (source) => source.enabled && (!options.sourceId || source.id === options.sourceId),
    );

    if (options.sourceId && !selected.length) {
      throw new IngestionError('source_not_found');
    }

    if (
      options.itemKey !== undefined &&
      !this.store.queue(options.sourceId!, options.itemKey).length
    ) {
      throw new IngestionError('item_not_found');
    }

    const runId = randomUUID();
    const startedAt = this.clock.now();
    const results: SourceResult[] = [];

    this.store.startRun(runId, startedAt);

    for (const source of selected) {
      if (options.signal?.aborted) {
        break;
      }

      const state = this.store.state(source.id);

      if (state.nextRunAt && state.nextRunAt > this.clock.now() && options.dueOnly) {
        continue;
      }

      const result = await this.processSource(runId, source, options);

      this.store.saveSource(runId, result);
      results.push(result);
    }

    const result: RunResult = {
      runId,
      startedAt,
      finishedAt: this.clock.now(),
      sources: results,
    };

    this.store.finishRun(result);

    return result;
  }

  private async processSource(
    runId: string,
    source: SourceConfig,
    options: RunOptions,
  ): Promise<SourceResult> {
    const start = Date.now();
    let retries = 0;
    let deferred: number | null = null;
    let reason: string | null = null;
    const completed: ItemResult[] = [];
    const summary = (status: SourceResult['status']): SourceResult => ({
      sourceId: source.id,
      status,
      candidates: completed.length,
      published: completed.filter((item) => item.status === 'published').length,
      skipped: completed.filter((item) => item.status === 'skipped').length,
      failed: completed.filter((item) => item.status === 'failed').length,
      retries: retries + completed.reduce((n, item) => n + item.retries, 0),
      durationMs: Date.now() - start,
      reason,
      failureStage:
        completed.find((item) => item.status === 'failed')?.stage ?? (reason ? 'discovery' : null),
    });

    if (this.busy.has(source.id)) {
      return summary('busy');
    }

    this.busy.add(source.id);

    try {
      let state = this.store.state(source.id);

      // Retry-After is a server instruction even for manual reruns.
      if (state.retryAfterAt && state.retryAfterAt > this.clock.now()) {
        reason = 'rate_limited';

        return summary('deferred');
      }

      const adapter = this.adapters[source.kind];
      if (!adapter) {
        throw new IngestionError('unsupported_source_kind');
      }
      let queue = [...this.store.queue(source.id, options.itemKey)].filter(
        (item) => options.itemKey !== undefined || options.retryFailed || item.status === 'pending',
      );

      if (options.itemKey === undefined && queue.length < 50) {
        const since =
          state.windowStart ?? new Date(Date.parse(this.clock.now()) - 30 * 86400000).toISOString();

        try {
          const page = await withRetry(
            () => adapter.discover(source, state.cursor, since, options.signal),
            () => retries++,
            options.signal,
            this.sleeper,
          );

          state = {
            cursor: page.nextCursor,
            windowStart: page.nextCursor ? since : null,
            nextRunAt: state.nextRunAt,
          };
          this.store.discovered(runId, source.id, page.candidates, state);
          queue = [
            ...new Map(
              [
                ...queue,
                ...this.store.queue(source.id).filter((item) => item.status === 'pending'),
              ].map((item) => [item.key, item]),
            ).values(),
          ];
        } catch (error) {
          reason = safeReason(error);

          if (error instanceof IngestionError) {
            deferred = error.retryAfterMs;
          }
        }
      }

      if (deferred === null) {
        for (const item of queue.slice(0, 50)) {
          if (options.signal?.aborted) {
            reason = 'cancelled';
            break;
          }

          const result = await this.pipeline.process(
            source,
            item,
            adapter,
            (i) => this.store.saveItem(runId, source.id, i),
            options.signal,
          );

          this.store.saveItem(
            runId,
            source.id,
            result.deferMs !== null || result.item.reason === 'cancelled'
              ? {
                  ...result.item,
                  status: 'pending',
                }
              : result.item,
          );
          completed.push(result.item);

          if (result.deferMs !== null) {
            deferred = result.deferMs;
            reason = result.item.reason;
            break;
          }
        }
      }

      state = this.store.state(source.id);

      const pending = this.store.queue(source.id).some((item) => item.status === 'pending');
      const delay = deferred ?? (state.cursor || pending ? 60000 : source.intervalMs);

      this.store.saveState(source.id, {
        ...state,
        retryAfterAt:
          deferred !== null
            ? new Date(Date.parse(this.clock.now()) + deferred).toISOString()
            : null,
        nextRunAt: new Date(Date.parse(this.clock.now()) + delay).toISOString(),
      });

      if (deferred !== null) {
        return summary('deferred');
      }

      if (reason || completed.some((item) => item.status === 'failed')) {
        return summary('failed');
      }

      return summary('completed');
    } catch (error) {
      reason = safeReason(error);

      return summary('failed');
    } finally {
      this.busy.delete(source.id);
    }
  }
}
