import type { Migration } from '../connection/migrations.js';

export const chatApiMigration: Migration = {
  version: 5,
  name: 'chat-api-records',
  sql: `
CREATE TABLE chat_api_tasks (
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  task_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.taskId')) STORED NOT NULL UNIQUE,
  request_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.requestId')) STORED NOT NULL,
  user_message_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.userMessageId')) STORED NOT NULL,
  parent_task_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.parentTaskId')) STORED,
  status TEXT GENERATED ALWAYS AS (json_extract(data,'$.status')) STORED NOT NULL
    CHECK(status IN ('running','stopping','completed','failed','cancelled')),
  revision INTEGER GENERATED ALWAYS AS (json_extract(data,'$.revision')) STORED NOT NULL
    CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  CHECK(json_extract(data,'$.userId')=user_id AND json_extract(data,'$.chatId')=chat_id),
  FOREIGN KEY(user_id,chat_id) REFERENCES chats(user_id,id),
  FOREIGN KEY(user_id,chat_id,user_message_id) REFERENCES chat_messages(user_id,chat_id,id),
  FOREIGN KEY(user_id,chat_id,parent_task_id) REFERENCES chat_api_tasks(user_id,chat_id,task_id),
  CHECK(parent_task_id IS NULL OR parent_task_id<>task_id),
  UNIQUE(user_id,chat_id,task_id), UNIQUE(user_id,chat_id,request_id),
  UNIQUE(user_id,chat_id,parent_task_id)
);
CREATE UNIQUE INDEX chat_api_one_active ON chat_api_tasks(user_id,chat_id)
  WHERE status IN ('running','stopping');
CREATE TABLE chat_api_requests (
  user_id TEXT NOT NULL, chat_id TEXT NOT NULL, request_id TEXT NOT NULL,
  task_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  PRIMARY KEY(user_id,chat_id,request_id),
  FOREIGN KEY(user_id,chat_id,task_id) REFERENCES chat_api_tasks(user_id,chat_id,task_id)
);
CREATE TABLE chat_api_pointers (
  user_id TEXT NOT NULL, chat_id TEXT NOT NULL,
  latest_task_id TEXT, current_session_id TEXT,
  PRIMARY KEY(user_id,chat_id),
  FOREIGN KEY(user_id,chat_id) REFERENCES chats(user_id,id),
  FOREIGN KEY(user_id,chat_id,latest_task_id) REFERENCES chat_api_tasks(user_id,chat_id,task_id),
  FOREIGN KEY(user_id,current_session_id) REFERENCES learning_sessions(user_id,id)
);
`,
};
