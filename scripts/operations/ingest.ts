import { loadConfig } from '../../src/bootstrap/config.js';
import { createIngestion, loadSources } from '../../src/bootstrap/ingestion.js';
import { IngestionScheduler } from '../../src/infrastructure/scheduling/ingestion-scheduler.js';
import { safeReason } from '../../src/business/ingestion/domain/models.js';

const args = process.argv.slice(2);
const mode = args.shift() ?? 'once';
const flags: Record<string, string> = {};

try {
  if (!['once', 'schedule', 'retry', 'status'].includes(mode)) {
    throw new Error('usage');
  }

  while (args.length) {
    const key = args.shift()!;
    const value = args.shift();

    if (
      !['--source', '--item', '--config', '--run', '--dir'].includes(key) ||
      !value ||
      value.startsWith('--') ||
      flags[key]
    ) {
      throw new Error('usage');
    }

    flags[key] = value;
  }

  if (mode === 'schedule' && (flags['--source'] || flags['--item'])) {
    throw new Error('usage');
  }

  if (flags['--item'] && (mode !== 'retry' || !flags['--source'])) {
    throw new Error('usage');
  }

  if (mode === 'status' && !flags['--run']) {
    throw new Error('usage');
  }

  const config = loadConfig(process.env, process.cwd(), flags['--dir']);
  console.error(`Database: ${config.databasePath}; raw files: ${config.rawFilesPath}`);
  const app = createIngestion(config, loadSources(flags['--config']));
  const controller = new AbortController();

  try {
    if (mode === 'schedule') {
      const scheduler = new IngestionScheduler(
        app.service,
        (result) => console.log(JSON.stringify(result)),
        app.settings.tickMs,
      );
      const stopped = new Promise<void>((resolve) => {
        const stop = () => resolve();

        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });

      scheduler.start();
      await stopped;
      await scheduler.stop();
    } else if (mode === 'status') {
      console.log(
        JSON.stringify(
          {
            run: app.store.getRun(flags['--run']!),
            items: app.store.runItems(flags['--run']!).map(({ candidate, ...item }) => ({
              ...item,
              title: candidate.title,
              url: candidate.url,
            })),
          },
          null,
          2,
        ),
      );
    } else {
      const stop = () => controller.abort();

      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);

      try {
        const result = await app.service.run({
          ...(flags['--source']
            ? {
                sourceId: flags['--source'],
              }
            : {}),
          ...(flags['--item']
            ? {
                itemKey: flags['--item'],
              }
            : {}),
          retryFailed: mode === 'retry',
          signal: controller.signal,
        });

        console.log(JSON.stringify(result, null, 2));

        if (controller.signal.aborted || result.sources.some((s) => s.status !== 'completed')) {
          process.exitCode = 1;
        }
      } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
    }
  } finally {
    app.close();
  }
} catch (error) {
  console.error(
    JSON.stringify({
      error:
        error instanceof Error && error.message === 'usage'
          ? 'Usage: ingest [once|schedule|retry|status] [--source ID] [--item ID] [--config PATH] [--run ID] [--dir PATH]'
          : safeReason(error),
    }),
  );
  process.exitCode = 1;
}
