import type { Migration } from '../connection/migrations.js';

/** Nested content is stored as JSON; generated keys keep indexes/FKs consistent with that content. */
export const learningMigration: Migration = {
  version: 1,
  name: 'learning-state',
  sql: `
CREATE TABLE topics (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized_name TEXT NOT NULL UNIQUE,
  parent_id TEXT REFERENCES topics(id), CHECK(parent_id IS NULL OR parent_id <> id)
);
CREATE TABLE topic_aliases (
  topic_id TEXT NOT NULL REFERENCES topics(id), alias TEXT NOT NULL, normalized_alias TEXT NOT NULL,
  PRIMARY KEY(topic_id, normalized_alias)
);
CREATE INDEX aliases_lookup ON topic_aliases(normalized_alias);
CREATE TABLE learning_sessions (
  data TEXT NOT NULL CHECK(json_valid(data)),
  id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) STORED NOT NULL,
  topic_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.topicId')) STORED NOT NULL REFERENCES topics(id),
  status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED NOT NULL
    CHECK(status IN ('in_progress','awaiting_answer','interrupted','failed','completed')),
  version INTEGER GENERATED ALWAYS AS (json_extract(data, '$.version')) STORED NOT NULL CHECK(version >= 1),
  review_task_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.reviewTaskId')) STORED REFERENCES review_tasks(id),
  UNIQUE(user_id,id)
);
CREATE INDEX sessions_scope ON learning_sessions(user_id, topic_id, id);
CREATE TABLE learning_steps (
  data TEXT NOT NULL CHECK(json_valid(data)), user_id TEXT NOT NULL,
  id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
  session_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.sessionId')) STORED NOT NULL,
  sequence INTEGER GENERATED ALWAYS AS (json_extract(data, '$.sequence')) STORED NOT NULL CHECK(sequence >= 0),
  status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED NOT NULL CHECK(status IN ('awaiting_answer','completed')),
  FOREIGN KEY(user_id,session_id) REFERENCES learning_sessions(user_id,id), UNIQUE(session_id,sequence)
);
CREATE UNIQUE INDEX one_unanswered_step ON learning_steps(session_id) WHERE status='awaiting_answer';
CREATE TABLE topic_mastery (
  data TEXT NOT NULL CHECK(json_valid(data)),
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) STORED NOT NULL,
  topic_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.topicId')) STORED NOT NULL REFERENCES topics(id),
  level INTEGER GENERATED ALWAYS AS (json_extract(data, '$.level')) STORED NOT NULL CHECK(level BETWEEN 0 AND 4),
  UNIQUE(user_id,topic_id)
);
CREATE TABLE review_tasks (
  data TEXT NOT NULL CHECK(json_valid(data)),
  id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) STORED NOT NULL,
  topic_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.topicId')) STORED NOT NULL REFERENCES topics(id),
  status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED NOT NULL CHECK(status IN ('pending','completed','cancelled')),
  due_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.dueAt')) STORED NOT NULL,
  created_by TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdBySessionId')) STORED NOT NULL,
  linked_session TEXT GENERATED ALWAYS AS (json_extract(data, '$.linkedSessionId')) STORED,
  FOREIGN KEY(user_id,created_by) REFERENCES learning_sessions(user_id,id),
  FOREIGN KEY(user_id,linked_session) REFERENCES learning_sessions(user_id,id), UNIQUE(user_id,id)
);
CREATE UNIQUE INDEX one_pending_review ON review_tasks(user_id,topic_id) WHERE status='pending';
CREATE TABLE mastery_changes (
  data TEXT NOT NULL CHECK(json_valid(data)),
  id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) STORED NOT NULL,
  topic_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.topicId')) STORED NOT NULL REFERENCES topics(id),
  session_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.sessionId')) STORED NOT NULL,
  FOREIGN KEY(user_id,session_id) REFERENCES learning_sessions(user_id,id)
);
CREATE TABLE review_history (
  data TEXT NOT NULL CHECK(json_valid(data)),
  id TEXT GENERATED ALWAYS AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) STORED NOT NULL,
  topic_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.topicId')) STORED NOT NULL REFERENCES topics(id),
  task_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.reviewTaskId')) STORED NOT NULL UNIQUE,
  session_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.sessionId')) STORED,
  FOREIGN KEY(user_id,task_id) REFERENCES review_tasks(user_id,id),
  FOREIGN KEY(user_id,session_id) REFERENCES learning_sessions(user_id,id)
);
CREATE TABLE completion_results (
  data TEXT NOT NULL CHECK(json_valid(data)), user_id TEXT NOT NULL,
  session_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.sessionId')) STORED NOT NULL UNIQUE,
  FOREIGN KEY(user_id,session_id) REFERENCES learning_sessions(user_id,id)
);
CREATE TABLE learning_operations (
  user_id TEXT NOT NULL, resource_id TEXT NOT NULL, action TEXT NOT NULL, operation_id TEXT NOT NULL,
  input_fingerprint TEXT NOT NULL, result TEXT NOT NULL CHECK(json_valid(result)),
  PRIMARY KEY(user_id,resource_id,action,operation_id)
);
CREATE TABLE learning_state_versions (
  user_id TEXT NOT NULL, topic_id TEXT NOT NULL REFERENCES topics(id), version INTEGER NOT NULL CHECK(version >= 1),
  PRIMARY KEY(user_id,topic_id)
);
`,
};
