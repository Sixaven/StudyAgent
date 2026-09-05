import type { Migration } from '../connection/migrations.js';

export const chatMigration: Migration = {
  version: 4,
  name: 'chat-persistence',
  sql: `
CREATE TABLE chats (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE,
  next_sequence INTEGER NOT NULL DEFAULT 1 CHECK(next_sequence BETWEEN 1 AND 9007199254740991),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 9007199254740991),
  UNIQUE(user_id,id)
);
CREATE TABLE chat_messages (
  user_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))
    CHECK(json_extract(data,'$.role') IN ('user','assistant'))
    CHECK(json_extract(data,'$.format') IN ('plain','markdown'))
    CHECK(json_type(data,'$.content')='text')
    CHECK(json_type(data,'$.references')='array')
    CHECK(json_extract(data,'$.origin.kind') IN ('interaction','legacy','local')), source_key TEXT,
  id TEXT GENERATED ALWAYS AS (json_extract(data,'$.id')) STORED NOT NULL UNIQUE,
  chat_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.chatId')) STORED NOT NULL,
  sequence INTEGER GENERATED ALWAYS AS (json_extract(data,'$.sequence')) STORED NOT NULL
    CHECK(sequence BETWEEN 1 AND 9007199254740991),
  FOREIGN KEY(user_id,chat_id) REFERENCES chats(user_id,id),
  UNIQUE(chat_id,sequence), UNIQUE(chat_id,source_key), UNIQUE(user_id,chat_id,id)
);
CREATE TABLE chat_message_links (
  user_id TEXT NOT NULL, chat_id TEXT NOT NULL, message_id TEXT NOT NULL,
  session_id TEXT NOT NULL, step_id TEXT REFERENCES learning_steps(id),
  kind TEXT NOT NULL CHECK(kind IN ('context','step','answer','evaluation')),
  CHECK(kind='context' OR step_id IS NOT NULL),
  FOREIGN KEY(user_id,chat_id,message_id) REFERENCES chat_messages(user_id,chat_id,id),
  FOREIGN KEY(user_id,session_id) REFERENCES learning_sessions(user_id,id)
);
CREATE UNIQUE INDEX chat_link_identity ON chat_message_links(message_id,session_id,ifnull(step_id,''),kind);
CREATE UNIQUE INDEX chat_canonical_fact ON chat_message_links(chat_id,step_id,kind)
  WHERE kind IN ('step','evaluation');
CREATE TABLE chat_artifact_links (
  user_id TEXT NOT NULL, chat_id TEXT NOT NULL, artifact_key TEXT NOT NULL,
  message_id TEXT NOT NULL, usage TEXT NOT NULL CHECK(usage IN ('created','referenced')),
  PRIMARY KEY(user_id,chat_id,artifact_key,message_id),
  FOREIGN KEY(user_id,chat_id,message_id) REFERENCES chat_messages(user_id,chat_id,id)
);
CREATE TABLE chat_operations (
  user_id TEXT NOT NULL, chat_id TEXT NOT NULL, operation_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL, result TEXT NOT NULL CHECK(json_valid(result)),
  PRIMARY KEY(user_id,chat_id,operation_key),
  FOREIGN KEY(user_id,chat_id) REFERENCES chats(user_id,id)
);
CREATE TABLE chat_backfills (name TEXT PRIMARY KEY);
`,
};
