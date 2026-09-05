import type { Migration } from '../connection/migrations.js';

export const ingestionMigration: Migration = {
  version: 3,
  name: 'ingestion',
  sql: `
CREATE TABLE ingestion_runs(id TEXT PRIMARY KEY, started_at TEXT NOT NULL, result_json TEXT);
CREATE TABLE ingestion_sources(source_id TEXT PRIMARY KEY, state_json TEXT NOT NULL);
CREATE TABLE ingestion_items(source_id TEXT NOT NULL, item_key TEXT NOT NULL, status TEXT NOT NULL,
  result_json TEXT NOT NULL, PRIMARY KEY(source_id,item_key));
CREATE TABLE ingestion_run_sources(run_id TEXT NOT NULL REFERENCES ingestion_runs(id), source_id TEXT NOT NULL,
  result_json TEXT NOT NULL, PRIMARY KEY(run_id,source_id));
CREATE TABLE ingestion_run_items(run_id TEXT NOT NULL REFERENCES ingestion_runs(id), source_id TEXT NOT NULL,
  item_key TEXT NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY(run_id,source_id,item_key));
CREATE INDEX ingestion_pending ON ingestion_items(source_id,status);
`,
};
