import type { Migration } from '../connection/migrations.js';

export const knowledgeMigration: Migration = {
  version: 2,
  name: 'knowledge',
  sql: `
CREATE TABLE knowledge_documents (
 id TEXT PRIMARY KEY, logical_key TEXT NOT NULL, content_hash TEXT NOT NULL,
 fetched_at TEXT NOT NULL, published_at TEXT, source_type TEXT NOT NULL,
 previous_id TEXT REFERENCES knowledge_documents(id), payload TEXT NOT NULL,
 is_current INTEGER NOT NULL DEFAULT 0 CHECK(is_current IN (0,1)), UNIQUE(logical_key, content_hash)
);
CREATE UNIQUE INDEX knowledge_current ON knowledge_documents(logical_key) WHERE is_current=1;
CREATE TABLE knowledge_chunks (
 id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES knowledge_documents(id),
 sequence INTEGER NOT NULL CHECK(sequence>=0), payload TEXT NOT NULL, UNIQUE(document_id, sequence)
);
CREATE VIRTUAL TABLE knowledge_fts USING fts5(title, section, body, chunk_id UNINDEXED, document_id UNINDEXED, tokenize='unicode61');
`,
};
