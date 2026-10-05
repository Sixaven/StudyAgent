import { LearningResetService } from '../../business/learning/services/reset-service.js';
import { randomUUID } from 'node:crypto';
import { utcTimestamp, type Clock, type IdGenerator } from '../../business/shared/contracts.js';
import type { ReferenceValidator } from '../../business/knowledge/services/reference-service.js';
import { MessageService } from '../../business/learning/services/chat/message-service.js';
import { ChatHistoryService } from '../../business/learning/services/chat/history-service.js';
import { LearningMessageService } from '../../business/learning/services/chat/learning-message-service.js';
import { StepService } from '../../business/learning/services/session/step-service.js';
import { SqliteLearningStore } from '../../infrastructure/sqlite/learning/learning-store.js';
import { SqliteLearningUnitOfWork } from '../../infrastructure/sqlite/connection/unit-of-work.js';
import { backfillChat } from '../../infrastructure/sqlite/learning/chat-backfill.js';
import type { SqliteDatabase } from '../../infrastructure/sqlite/connection/database.js';

/** Trusted application composition; do not expose coordination or stores as Agent tools. */
export function createChat(
  database: SqliteDatabase,
  options: { clock?: Clock; ids?: IdGenerator; references?: ReferenceValidator } = {},
) {
  const clock = options.clock ?? { now: () => utcTimestamp(new Date().toISOString()) };
  const ids = options.ids ?? { next: randomUUID };
  const dependencies = { store: new SqliteLearningStore(database), clock, ids };
  const unit = new SqliteLearningUnitOfWork(database);
  const messages = new MessageService(unit, clock, ids, options.references);
  const history = new ChatHistoryService(messages);
  const chatLearning = new LearningMessageService(
    messages,
    new StepService(dependencies, options.references),
  );
  backfillChat(database, unit, messages, chatLearning);

  return {
    chat: {
      getOrCreate: messages.getOrCreate.bind(messages),
      appendUser: messages.appendUser.bind(messages),
      appendAssistant: messages.appendAssistant.bind(messages),
      linkArtifacts: messages.linkArtifacts.bind(messages),
      getMessages: history.getMessages.bind(history),
      getArtifacts: history.getArtifacts.bind(history),
    },
    reset: new LearningResetService(),
    chatLearning: {
      appendStep: chatLearning.appendStep.bind(chatLearning),
      submitEvaluation: chatLearning.submitEvaluation.bind(chatLearning),
    },
    steps: new StepService(dependencies, options.references, chatLearning),
    // Methods below join an already-open transaction and never start their own.
    chatTransactions: {
      run: unit.coordinate.bind(unit),
      getOrCreate: messages.getOrCreateInTransaction.bind(messages),
      appendUser: messages.appendUserInTransaction.bind(messages),
      appendAssistant: messages.appendAssistantInTransaction.bind(messages),
      linkArtifacts: messages.linkArtifactsInTransaction.bind(messages),
      getMessages: history.getMessagesInTransaction.bind(history),
      getArtifacts: history.getArtifactsInTransaction.bind(history),
    },
  };
}
