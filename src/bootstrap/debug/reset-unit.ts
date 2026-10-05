import type { openBusinessSystem } from '../business.js';
import type { DebugResetUnit } from '../../application/debug/ports/reset.js';
import {
  DebugError,
  type ResetInput,
  type ResetCompleted,
} from '../../application/debug/contracts/reset.js';
import { SqliteTaskStore } from '../../infrastructure/sqlite/chat-api/task-store.js';
import { SqliteResetReceiptStore } from '../../infrastructure/sqlite/debug/reset-receipt-store.js';
export function createResetUnit(
  system: ReturnType<typeof openBusinessSystem>,
  userId: string,
): DebugResetUnit {
  const transactions = system.learning.chatTransactions;
  const run = <T>(
    action: (
      work: Parameters<Parameters<typeof transactions.run>[1]>[0],
      participant: {
        get(requestId: string): ResetCompleted | null;
        save(input: ResetInput, receipt: ResetCompleted): void;
        clearTasks(): void;
      },
    ) => T,
  ): T => {
    let applicationError: DebugError | undefined;
    try {
      return transactions.run(
        (database) => {
          const receipts = new SqliteResetReceiptStore(database);
          const tasks = new SqliteTaskStore(database);
          return {
            get: (requestId: string) => receipts.get(userId, requestId),
            save: (input: ResetInput, receipt: ResetCompleted) =>
              receipts.save(userId, input, receipt),
            clearTasks: () => tasks.clearUser(userId),
          };
        },
        (work, participant) => {
          try {
            return action(work, participant) as T extends PromiseLike<unknown> ? never : T;
          } catch (error) {
            if (error instanceof DebugError) {
              applicationError = error;
            }
            throw error;
          }
        },
      );
    } catch (error) {
      throw applicationError ?? error;
    }
  };
  return {
    receipt(requestId) {
      return run((_work, participant) => participant.get(requestId));
    },
    currentChatId() {
      return run((work) => transactions.getOrCreate(work, userId).id);
    },
    commit(input) {
      return run((work, participant) => {
        const saved = participant.get(input.requestId);
        if (saved) {
          return saved;
        }
        const current = transactions.getOrCreate(work, userId);
        if (current.id !== input.expectedChatId) {
          throw new DebugError(409, 'stale_chat', '聊天身份已过期。');
        }
        work.maintenance.prepareReset();
        participant.clearTasks();
        system.learning.reset.clearInTransaction(work, userId);
        const chat = transactions.getOrCreate(work, userId);
        const receipt: ResetCompleted = {
          requestId: input.requestId,
          status: 'completed',
          previousChatId: current.id,
          chatId: chat.id,
          completedAt: new Date().toISOString(),
        };
        participant.save(input, receipt);
        work.maintenance.verifyReset();
        return receipt;
      });
    },
  };
}
