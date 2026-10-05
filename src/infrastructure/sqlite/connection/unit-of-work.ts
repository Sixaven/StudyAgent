import { SqliteLearningReset } from '../learning/maintenance/learning-reset.js';
import { SqliteChatReset } from '../learning/maintenance/chat-reset.js';
import type {
  LearningUnitOfWork,
  LearningWork,
} from '../../../business/learning/ports/learning-unit-of-work.js';
import { SqliteChatAccess } from '../learning/chat-store.js';
import { SqliteLearningAccess, storageError } from '../learning/learning-store.js';
import type { SqliteDatabase } from './database.js';

/** Application adapters can construct their participant on this same connection. */
export class SqliteLearningUnitOfWork implements LearningUnitOfWork {
  constructor(private readonly database: SqliteDatabase) {}

  run<T>(work: (scope: LearningWork) => T extends PromiseLike<unknown> ? never : T): T {
    return this.coordinate(
      () => ({}),
      (scope) => work(scope),
    );
  }

  coordinate<P extends object, T>(
    createParticipant: (database: SqliteDatabase) => P,
    work: (scope: LearningWork, participant: P) => T extends PromiseLike<unknown> ? never : T,
  ): T {
    try {
      return this.database.transaction(() => {
        let active = true;
        // A retained method must not become an autocommit writer after callback exit.
        const guard = <A extends object>(access: A): A =>
          new Proxy(access, {
            get(target, key) {
              const member = Reflect.get(target, key);
              if (typeof member !== 'function') {
                throw new Error('Transaction participants expose methods only');
              }
              return (...args: unknown[]) => {
                if (!active) {
                  throw new Error('Transaction scope has expired');
                }
                return member.apply(target, args);
              };
            },
          });
        const learningReset = new SqliteLearningReset(this.database);
        const chatReset = new SqliteChatReset(this.database);
        try {
          return work(
            {
              learning: guard(new SqliteLearningAccess(this.database)),
              chat: guard(new SqliteChatAccess(this.database)),
              maintenance: guard({
                prepareReset: () => learningReset.prepareReset(),
                clearLearningUser: (userId: string) => learningReset.clearUser(userId),
                clearChatUser: (userId: string) => chatReset.clearUser(userId),
                verifyReset: () => learningReset.verifyReset(),
              }),
            },
            guard(createParticipant(this.database)),
          );
        } finally {
          active = false;
        }
      });
    } catch (error) {
      return storageError(error);
    }
  }
}
