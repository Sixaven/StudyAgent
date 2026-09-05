import type { IngestionRunService } from '../../business/ingestion/services/run-service.js';
import type { RunResult } from '../../business/ingestion/domain/models.js';

export class IngestionScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;

  private active: Promise<void> | undefined;

  private controller: AbortController | undefined;

  constructor(
    private readonly service: IngestionRunService,
    private readonly report: (
      result:
        | RunResult
        | {
            error: 'scheduler_error';
          },
    ) => void,
    private readonly tickMs = 60000,
  ) {
    if (!Number.isSafeInteger(tickMs) || tickMs < 1) {
      throw new Error('Invalid scheduler interval');
    }
  }

  start(): void {
    if (this.timer) {
      return;
    }

    this.controller = new AbortController();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    void this.tick();
  }

  async tick(): Promise<void> {
    if (this.active) {
      return this.active;
    }

    this.active = (async () => {
      try {
        this.report(
          await this.service.run({
            dueOnly: true,
            ...(this.controller
              ? {
                  signal: this.controller.signal,
                }
              : {}),
          }),
        );
      } catch {
        this.report({
          error: 'scheduler_error',
        });
      }
    })();

    try {
      await this.active;
    } finally {
      this.active = undefined;
    }
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
    }

    this.timer = undefined;
    this.controller?.abort();
    await this.active;
  }
}
