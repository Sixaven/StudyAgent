import { randomUUID } from 'node:crypto';
import { utcTimestamp, type Clock, type IdGenerator } from '../business/shared/contracts.js';
import type { LearningStore } from '../business/learning/ports/learning-store.js';
import type { TopicStore } from '../business/learning/ports/topic-store.js';
import { TopicService } from '../business/learning/services/topic-service.js';
import { SessionService } from '../business/learning/services/session/session-service.js';
import { StepService } from '../business/learning/services/session/step-service.js';
import { ReviewService } from '../business/learning/services/settlement/review-service.js';
import { CompletionService } from '../business/learning/services/settlement/completion-service.js';
import { ContextService } from '../business/learning/services/context-service.js';
import { SqliteDatabase } from '../infrastructure/sqlite/connection/database.js';
import { SqliteLearningStore } from '../infrastructure/sqlite/learning/learning-store.js';
import { SqliteTopicStore } from '../infrastructure/sqlite/learning/topic-store.js';
import { migrate } from '../infrastructure/sqlite/connection/migrations.js';
import { loadConfig, type AppConfig } from './config.js';
import {
  ReferenceService,
  type ReferenceValidator,
} from '../business/knowledge/services/reference-service.js';
import { SqliteKnowledgeStore } from '../infrastructure/sqlite/knowledge/knowledge-store.js';
import { PublishService } from '../business/knowledge/services/publish-service.js';
import { QueryService } from '../business/knowledge/services/query-service.js';
import type { RetrievalEventSink } from '../business/knowledge/ports/retrieval-events.js';
import type { SourceConfig } from '../business/ingestion/domain/models.js';
import type { HttpClient } from '../infrastructure/sources/http-client.js';
import type { Sleeper } from '../business/ingestion/policies/retry-policy.js';
import { createIngestion, loadSources } from './ingestion.js';
import { createChat } from './chat/index.js';

export { createKnowledge } from './knowledge.js';

export function createLearningServices(
  store: LearningStore,
  topicStore: TopicStore,
  options: {
    clock?: Clock;
    ids?: IdGenerator;
    references?: ReferenceValidator;
  } = {},
) {
  const dependencies = {
    store,
    clock: options.clock ?? {
      now: () => utcTimestamp(new Date().toISOString()),
    },
    ids: options.ids ?? {
      next: randomUUID,
    },
  };
  const topics = new TopicService(topicStore);
  const sessions = new SessionService(dependencies, topics);

  return {
    topics,
    sessions,
    steps: new StepService(dependencies, options.references),
    reviews: new ReviewService(dependencies, sessions),
    completion: new CompletionService(dependencies),
    context: new ContextService(store),
  };
}

export function openBusiness(
  options: {
    config?: AppConfig;
    clock?: Clock;
    ids?: IdGenerator;
  } = {},
) {
  const config = options.config ?? loadConfig();
  const database = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);

  try {
    migrate(database);

    return {
      ...createLearningServices(
        new SqliteLearningStore(database),
        new SqliteTopicStore(database),
        options,
      ),
      ...createChat(database, options),
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

export { createIngestion } from './ingestion.js';

/** Shared connection with separate learning, query and management capabilities. */
export function openBusinessSystem(
  options: {
    config?: AppConfig;
    sources?: readonly SourceConfig[];
    clock?: Clock;
    ids?: IdGenerator;
    events?: RetrievalEventSink;
    http?: HttpClient;
    sleeper?: Sleeper;
  } = {},
) {
  const config = options.config ?? loadConfig();
  const sources = options.sources ?? loadSources();
  const database = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);
  const active = new Set<Promise<unknown>>();
  const cancellation = new AbortController();
  let closing: Promise<void> | undefined;

  try {
    migrate(database);

    const store = new SqliteKnowledgeStore(database);
    const references = new ReferenceService(store);
    const learningServices = createLearningServices(
      new SqliteLearningStore(database),
      new SqliteTopicStore(database),
      {
        ...options,
        references,
      },
    );
    const learning = { ...learningServices, ...createChat(database, { ...options, references }) };
    const query = new QueryService(
      store,
      options.clock ?? {
        now: () => utcTimestamp(new Date().toISOString()),
      },
      options.events,
    );
    const ingestion = createIngestion(config, sources, {
      ...options,
      database,
    });

    return {
      learning,
      knowledge: {
        query,
      },
      management: {
        publish: new PublishService(
          store,
          sources.filter((source) => source.enabled).map((source) => source.id),
        ),
        history: {
          getCurrentVersion: store.getCurrentVersion.bind(store),
          getVersion: store.getVersion.bind(store),
          getChunks: store.getChunks.bind(store),
        },
      },
      ingestion: {
        run(input: Parameters<typeof ingestion.service.run>[0] = {}) {
          if (closing) {
            return Promise.reject(new Error('Business system is closing'));
          }

          const signal = input.signal
            ? AbortSignal.any([input.signal, cancellation.signal])
            : cancellation.signal;
          const task = ingestion.service.run({
            ...input,
            signal,
          });

          active.add(task);
          void task.then(
            () => active.delete(task),
            () => active.delete(task),
          );

          return task;
        },
      },
      close(): Promise<void> {
        closing ??= (async () => {
          cancellation.abort();
          await Promise.allSettled([...active]);
          database.close();
        })();

        return closing;
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
