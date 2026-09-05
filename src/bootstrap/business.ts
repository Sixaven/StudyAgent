import { randomUUID } from 'node:crypto';
import { utcTimestamp, type Clock, type IdGenerator } from '../business/shared/contracts.js';
import type { LearningStore } from '../business/learning/learning-store.js';
import type { TopicStore } from '../business/learning/topic-store.js';
import { TopicService } from '../business/learning/topic-service.js';
import { SessionService } from '../business/learning/session-service.js';
import { StepService } from '../business/learning/step-service.js';
import { ReviewService } from '../business/learning/review-service.js';
import { CompletionService } from '../business/learning/completion-service.js';
import { ContextService } from '../business/learning/context-service.js';
import { SqliteDatabase } from '../infrastructure/sqlite/database.js';
import { SqliteLearningStore } from '../infrastructure/sqlite/learning-store.js';
import { SqliteTopicStore } from '../infrastructure/sqlite/topic-store.js';
import { migrate } from '../infrastructure/sqlite/migrations.js';
import { loadConfig, type AppConfig } from './config.js';

export { createKnowledge } from './knowledge.js';

export function createLearningServices(store: LearningStore, topicStore: TopicStore, options: { clock?: Clock; ids?: IdGenerator } = {}) {
  const deps = { store, clock: options.clock ?? { now: () => utcTimestamp(new Date().toISOString()) }, ids: options.ids ?? { next: randomUUID } };
  const topics = new TopicService(topicStore);
  const sessions = new SessionService(deps, topics);
  return { topics, sessions, steps: new StepService(deps), reviews: new ReviewService(deps, sessions), completion: new CompletionService(deps), context: new ContextService(store) };
}
export function openBusiness(options: { config?: AppConfig; clock?: Clock; ids?: IdGenerator } = {}) {
  const config = options.config ?? loadConfig();
  const database = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);
  try {
    migrate(database);
    return { ...createLearningServices(new SqliteLearningStore(database), new SqliteTopicStore(database), options), close: () => database.close() };
  } catch (error) { database.close(); throw error; }
}
export { createIngestion } from './ingestion.js';
