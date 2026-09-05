import { utcTimestamp, type Clock } from '../business/shared/contracts.js';
import { SqliteDatabase } from '../infrastructure/sqlite/connection/database.js';
import { migrate } from '../infrastructure/sqlite/connection/migrations.js';
import { SqliteKnowledgeStore } from '../infrastructure/sqlite/knowledge/knowledge-store.js';
import { LocalArchive } from '../infrastructure/raw-files/local-archive.js';
import { PublishService } from '../business/knowledge/services/publish-service.js';
import { QueryService } from '../business/knowledge/services/query-service.js';
import type { RetrievalEventSink } from '../business/knowledge/ports/retrieval-events.js';
import type { AppConfig } from './config.js';

/** Independently usable by fixtures/ingestion; learning composition can coexist. */
export function createKnowledge(
  config: AppConfig,
  allowedSourceIds: readonly string[],
  options: {
    clock?: Clock;
    events?: RetrievalEventSink;
  } = {},
) {
  const database = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);

  try {
    migrate(database);

    const store = new SqliteKnowledgeStore(database);
    const archive = new LocalArchive(config.rawFilesPath);

    return {
      publish: new PublishService(store, allowedSourceIds),
      query: new QueryService(
        store,
        options.clock ?? {
          now: () => utcTimestamp(new Date().toISOString()),
        },
        options.events,
      ),
      archive,
      history: {
        getVersion: store.getVersion.bind(store),
        getChunks: store.getChunks.bind(store),
      },
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
