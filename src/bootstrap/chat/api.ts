import { ChatWriteGate } from '../../application/chat/services/write-gate.js';
import { createResetUnit } from '../debug/reset-unit.js';
import { loadDebugConfig, validateDebugConfig, type DebugConfig } from '../debug/config.js';
import { createDebug } from '../debug/create-debug.js';
import type { ContextDiagnosticSink } from '../../agent/context/diagnostics.js';
import { openBusinessSystem } from '../business.js';
import { ChatApiError } from '../../application/chat/contracts.js';
import type { ChatWriteUnit, ChatWriteWork } from '../../application/chat/ports.js';
import { ChatQueries } from '../../application/chat/services/queries.js';
import { SqliteTaskStore } from '../../infrastructure/sqlite/chat-api/task-store.js';
import { createChatServer } from '../../infrastructure/http/chat/server.js';
import { ChatAcceptance } from '../../application/chat/services/acceptance.js';
import { ChatExecution, type ChatRun } from '../../application/chat/services/execution.js';
import { ReplyStreams } from '../../application/chat/streaming/reply-streams.js';
import { ChatEvents } from '../../infrastructure/http/chat/events.js';
import { createChatRunner } from '../../agent/chat/runner.js';
import { createAgentBusiness } from '../agent/business-adapter.js';
import type { Model } from '../../agent/contracts.js';
import type { AgentEngine } from '../../agent/engines/contracts.js';
import type { ContextOptions } from '../../agent/runtime/context.js';
import { ChatLifecycle } from '../../application/chat/services/lifecycle.js';
import { createChatRecovery } from '../../agent/chat/recovery/policy.js';
import { contextBudget } from '../../agent/context/budget.js';

export function createChatReadUnit(system: ReturnType<typeof openBusinessSystem>): ChatWriteUnit {
  const transactions = system.learning.chatTransactions;
  return {
    run<T>(callback: (access: ChatWriteWork) => T): T {
      let applicationError: ChatApiError | undefined;
      try {
        return transactions.run(
          (database) => new SqliteTaskStore(database),
          (work, tasks) => {
            try {
              return callback({
                tasks,
                appendUser: (input) => transactions.appendUser(work, input),
                linkArtifacts: (input) => transactions.linkArtifacts(work, input),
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
  debug?: DebugConfig;
  serviceMode?: 'read' | 'script' | 'real';
  host?: string;
  port?: number;
  business?: Parameters<typeof openBusinessSystem>[0];
  model?: Model;
  engine?: AgentEngine;
  context?: ContextOptions;
  modelTimeoutMs?: number;
  taskTimeoutMs?: number;
  diagnostic?: ContextDiagnosticSink;
  modelName?: string;
  /** Trusted runner injection for controlled integration and protocol checks. */
  run?: ChatRun;
}) {
  if (options.engine && options.model) {
    throw new Error('Specify engine or model, not both');
  }
  const selected = options.engine ?? options.model;
  if (options.run && selected) {
    throw new Error('Specify run or model/engine, not both');
  }
  if (!options.userId.trim()) {
    throw new Error('userId must not be empty');
  }
  for (const timeout of [options.modelTimeoutMs, options.taskTimeoutMs]) {
    if (
      timeout !== undefined &&
      (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647)
    ) {
      throw new Error('Timeout must be a positive bounded integer');
    }
  }
  const debugConfig = options.debug ? validateDebugConfig(options.debug) : loadDebugConfig();
  if (selected && options.context) {
    contextBudget(options.context); // Validate before opening storage or accepting writes.
  }
  const serviceMode = options.serviceMode ?? (selected || options.run ? 'script' : 'read');
  if ((serviceMode === 'read') !== !(selected || options.run)) {
    throw new Error('Service mode does not match execution');
  }
  const debug = createDebug(debugConfig, {
    serviceMode,
    engine: serviceMode === 'read' ? null : (options.engine?.name ?? 'manual'),
    model: serviceMode === 'read' ? null : (options.modelName ?? 'offline-script'),
  });
  const system = openBusinessSystem(options.business);
  try {
    const unit = createChatReadUnit(system);
    const events = new ChatEvents();
    const replies = new ReplyStreams((event) => {
      const task = queries.task(event.taskId).task;
      if (task.status === 'running') {
        events.publish({ ...event, taskRevision: task.revision });
      }
    });
    const queries = new ChatQueries(unit, options.userId, replies);
    const recovery = createChatRecovery(createAgentBusiness(system));
    let execution: ChatExecution | null = null;
    if (options.run || selected) {
      const run =
        options.run ??
        createChatRunner(
          {
            learning: createAgentBusiness(system),
            messages: system.learning.chat,
            writes: system.learning.chatLearning,
          },
          selected!,
          {
            ...(options.modelName ? { modelName: options.modelName } : {}),
            ...(options.context ? { context: options.context } : {}),
            ...(options.modelTimeoutMs ? { modelTimeoutMs: options.modelTimeoutMs } : {}),
          },
        );
      execution = new ChatExecution(
        unit,
        queries,
        run,
        events.publish,
        options.taskTimeoutMs,
        recovery,
        options.diagnostic,
        replies,
        debug.observer,
        serviceMode === 'real' ? 'real' : 'script',
      );
    }
    const gate = new ChatWriteGate();
    const reset = debug.reset(
      createResetUnit(system, options.userId),
      {
        block: () => gate.block(),
        drain: async () => {
          await execution?.drain();
        },
        release: () => gate.release(),
      },
      (oldChatId) => {
        for (const cleanup of [
          () => debug.store.clearChat(options.userId, oldChatId),
          () => events.clearChat(oldChatId),
          () => replies.clearFinished(),
        ]) {
          try {
            cleanup();
          } catch {
            // Independent cache cleanup must not prevent other resources from closing.
          }
        }
      },
    );
    const acceptance = new ChatAcceptance(
      unit,
      queries,
      options.userId,
      (task, text, sessionId) => {
        execution!.dispatch(task, text, sessionId);
      },
      () => !!execution?.writable,
      gate,
    );
    const lifecycle = new ChatLifecycle(unit, queries, options.userId, recovery, execution, gate);
    const pendingTaskId = lifecycle.reconcile();
    const server = createChatServer(
      queries,
      execution ? { acceptance, events, lifecycle } : undefined,
      debug.handler(
        queries,
        options.userId,
        {
          read() {
            return system.learning.chatTransactions.run(
              (database) => new SqliteTaskStore(database),
              (work, tasks) => {
                const chat = system.learning.chatTransactions.getOrCreate(work, options.userId);
                const pointer = tasks.getPointer({ userId: options.userId, chatId: chat.id });
                const snapshot = pointer.currentSessionId
                  ? system.learning.context.getSessionInTransaction(
                      work.learning,
                      options.userId,
                      pointer.currentSessionId,
                    )
                  : null;
                return {
                  chatId: chat.id,
                  snapshot,
                  topicName: snapshot
                    ? system.learning.topics.get(snapshot.session.topicId).name
                    : null,
                };
              },
            );
          },
        },
        reset,
      ),
    );
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 3000, options.host ?? '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    let closing: Promise<void> | null = null;
    return {
      address: server.address(),
      pendingTaskId,
      close(): Promise<void> {
        if (!closing) {
          gate.close();
          const resetClosed = reset.shutdown();
          closing = (async () => {
            const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
            try {
              await execution?.close();
              await resetClosed;
              replies.close();
              events.close();
              server.closeAllConnections();
              await httpClosed;
            } finally {
              await resetClosed;
              await system.close();
            }
          })();
        }
        return closing;
      },
    };
  } catch (error) {
    await system.close();
    throw error;
  }
}
