import type { LearningSession } from '../../../business/learning/domain/models.js';
import {
  localOrigin,
  type MessageService,
} from '../../../business/learning/services/chat/message-service.js';
import type { LearningMessageService } from '../../../business/learning/services/chat/learning-message-service.js';
import type { SqliteDatabase } from '../connection/database.js';
import type { SqliteLearningUnitOfWork } from '../connection/unit-of-work.js';
import { operationArtifact } from '../../../business/learning/domain/chat.js';
import type { LearningStep } from '../../../business/learning/domain/models.js';
import { canonical } from '../../../business/learning/services/service-support.js';

/** Startup only, before accepting writes. A failure rolls back both messages and the marker. */
export function backfillChat(
  database: SqliteDatabase,
  unit: SqliteLearningUnitOfWork,
  messages: MessageService,
  learning: LearningMessageService,
): void {
  unit.run((work) => {
    const name = 'learning-to-chat-v1';
    if (database.connection.prepare('SELECT name FROM chat_backfills WHERE name=?').get(name)) {
      return;
    }
    const sessions = database.connection
      .prepare("SELECT data FROM learning_sessions ORDER BY json_extract(data,'$.startedAt'),id")
      .all();
    const origin = { ...localOrigin, kind: 'legacy' as const };
    for (const row of sessions) {
      const session = JSON.parse(String(row['data'])) as LearningSession;
      const chat = messages.getOrCreateInTransaction(work, session.userId);
      const scope = { userId: session.userId, chatId: chat.id };
      learning.projectSession(work, scope, session, origin);
      for (const step of work.learning.listSteps(session.userId, session.id)) {
        learning.projectSavedStep(work, scope, step, origin);
      }
    }
    // Historical requests do not exist, but actual business operation identities do.
    const operations = database.connection
      .prepare(
        "SELECT * FROM learning_operations WHERE action IN ('start_session','append_step','submit_answer') ORDER BY user_id,resource_id,action,operation_id",
      )
      .all();
    for (const row of operations) {
      const userId = String(row['user_id']);
      const action = String(row['action']);
      const chat = messages.getOrCreateInTransaction(work, userId);
      const scope = { userId, chatId: chat.id };
      const operation = operationArtifact({
        userId,
        resourceId: String(row['resource_id']),
        action,
        operationId: String(row['operation_id']),
      });
      if (action === 'start_session') {
        const result = JSON.parse(String(row['result'])) as LearningSession;
        const message = work.chat.getBySource(scope, canonical(['session', result.id]));
        if (message) {
          messages.correlate(work, scope, message.id, origin, 'referenced', operation);
        }
      } else {
        const result = JSON.parse(String(row['result'])) as LearningStep;
        learning.projectSavedStep(work, scope, result, origin, operation);
      }
    }
    database.connection.prepare('INSERT INTO chat_backfills(name) VALUES(?)').run(name);
  });
}
