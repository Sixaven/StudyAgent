import { utcTimestamp, type Clock } from '../business/shared/contracts.js';
import { SqliteDatabase } from '../infrastructure/sqlite/database.js';
import { migrate } from '../infrastructure/sqlite/migrations.js';
import { SqliteKnowledgeStore } from '../infrastructure/sqlite/knowledge-store.js';
import { LocalArchive } from '../infrastructure/raw-files/local-archive.js';
import { PublishService } from '../business/knowledge/publish-service.js';
import { QueryService } from '../business/knowledge/query-service.js';
import type { RetrievalEventSink } from '../business/knowledge/retrieval-events.js';
import type { AppConfig } from './config.js';
/** Independently usable by fixtures/ingestion; learning composition can coexist. */
export function createKnowledge(config: AppConfig, allowedSourceIds: readonly string[], options: { clock?: Clock; events?: RetrievalEventSink } = {}) {
  const database = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);
  try {
    migrate(database);
    const store = new SqliteKnowledgeStore(database), archive = new LocalArchive(config.rawFilesPath);
    return { publish: new PublishService(store, allowedSourceIds), query: new QueryService(store, options.clock ?? { now: () => utcTimestamp(new Date().toISOString()) }, options.events),
      archive, history: { getVersion: store.getVersion.bind(store), getChunks: store.getChunks.bind(store) }, close: () => database.close() };
  } catch (e) { database.close(); throw e; }
}
