import { openBusinessSystem } from '../business.js';
import { ChatApiError } from '../../application/chat/contracts.js';
import type { ChatReadUnit, ChatReadWork } from '../../application/chat/ports.js';
import { ChatQueries } from '../../application/chat/services/queries.js';
import { SqliteTaskStore } from '../../infrastructure/sqlite/chat-api/task-store.js';
import { createChatServer } from '../../infrastructure/http/chat/server.js';

export function createChatReadUnit(system: ReturnType<typeof openBusinessSystem>): ChatReadUnit {
  const transactions = system.learning.chatTransactions;
  return {
    run<T>(callback: (access: ChatReadWork) => T): T {
      let applicationError: ChatApiError | undefined;
      try {
        return transactions.run(
          (database) => new SqliteTaskStore(database),
          (work, tasks) => {
            try {
              return callback({
                tasks,
                getOrCreateChat: (userId) => transactions.getOrCreate(work, userId),
                getMessages: (scope, beforeSequence, limit) =>
                  transactions.getMessages(work, {
                    ...scope,
                    ...(beforeSequence === undefined ? {} : { beforeSequence }),
                    limit,
                  }),
                getArtifacts: (scope, taskId) =>
                  transactions.getArtifacts(work, { ...scope, key: { kind: 'task', id: taskId } }),
              }) as T extends PromiseLike<unknown> ? never : T;
            } catch (error) {
              if (error instanceof ChatApiError) {
                applicationError = error;
              }
              throw error;
            }
          },
        );
      } catch (error) {
        // Preserve application errors only after the business coordinator has rolled back.
        throw applicationError ?? error;
      }
    },
  };
}

export async function openChatApi(options: {
  userId: string;
  host?: string;
  port?: number;
  business?: Parameters<typeof openBusinessSystem>[0];
}) {
  if (!options.userId.trim()) {
    throw new Error('userId must not be empty');
  }
  const system = openBusinessSystem(options.business);
  const queries = new ChatQueries(createChatReadUnit(system), options.userId);
  const server = createChatServer(queries);
  try {
    const pendingTaskId = queries.chat().activeTask?.task.taskId ?? null;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 3000, options.host ?? '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    return {
      address: server.address(),
      pendingTaskId,
      async close() {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        await system.close();
      },
    };
  } catch (error) {
    await system.close();
    throw error;
  }
}
