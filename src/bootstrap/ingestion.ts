import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { utcTimestamp, type Clock } from '../business/shared/contracts.js';
import { sourceRegistry } from '../business/ingestion/source-registry.js';
import type { SourceConfig } from '../business/ingestion/models.js';
import { IngestionPipeline } from '../business/ingestion/pipeline.js';
import { IngestionRunService } from '../business/ingestion/run-service.js';
import { SqliteDatabase } from '../infrastructure/sqlite/database.js';
import { migrate } from '../infrastructure/sqlite/migrations.js';
import { SqliteIngestionStore } from '../infrastructure/sqlite/ingestion-store.js';
import { SqliteKnowledgeStore } from '../infrastructure/sqlite/knowledge-store.js';
import { LocalArchive } from '../infrastructure/raw-files/local-archive.js';
import { PublishService } from '../business/knowledge/publish-service.js';
import { SafeHttpClient, type HttpClient } from '../infrastructure/sources/http-client.js';
import { FeedAdapter } from '../infrastructure/sources/feed-adapter.js';
import { GithubReleaseAdapter } from '../infrastructure/sources/github-release-adapter.js';
import { ArticleContentParser } from '../infrastructure/sources/content-parser.js';
import type { AppConfig } from './config.js';
import type { Sleeper } from '../business/ingestion/retry-policy.js';
export function loadSources(path = resolve('config/sources.json')): readonly SourceConfig[] { return sourceRegistry(JSON.parse(readFileSync(path, 'utf8'))); }
export function createIngestion(config: AppConfig, sources: readonly SourceConfig[], options: { http?: HttpClient; clock?: Clock; sleeper?: Sleeper; database?: SqliteDatabase } = {}) {
  const validated = sourceRegistry(sources), database = options.database ?? new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);
  const close = () => { if (!options.database) database.close(); };
  try {
    migrate(database);
    const settings = loadIngestionSettings();
    const http = options.http ?? new SafeHttpClient(settings.timeoutMs, settings.maxBytes), store = new SqliteIngestionStore(database);
    const pipeline = new IngestionPipeline(new LocalArchive(config.rawFilesPath), new ArticleContentParser(), new PublishService(new SqliteKnowledgeStore(database), validated.filter(s => s.enabled).map(s => s.id)), options.sleeper);
    const service = new IngestionRunService(validated, { github: new GithubReleaseAdapter(http), feed: new FeedAdapter(http) }, store, pipeline, options.clock ?? { now: () => utcTimestamp(new Date().toISOString()) }, options.sleeper);
    return { service, store, settings, close };
  } catch (e) { close(); throw e; }
}
export function loadIngestionSettings(env: NodeJS.ProcessEnv = process.env) {
  const integer = (key: string, fallback: number, max: number) => {
    const raw = env[key] ?? String(fallback), n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(`Invalid ${key}`);
    return n;
  };
  return { timeoutMs: integer('STUDY_INGEST_TIMEOUT_MS', 15000, 60000), maxBytes: integer('STUDY_INGEST_MAX_BYTES', 5 * 1024 * 1024, 20 * 1024 * 1024), tickMs: integer('STUDY_INGEST_TICK_MS', 60000, 3600000) };
}
