import { writeSync } from 'node:fs';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { SqliteTaskStore } from '../../src/infrastructure/sqlite/chat-api/task-store.js';
import { MemoryTraceStore } from '../../src/infrastructure/debug/memory-trace-store.js';
import { ChatExecution } from '../../src/application/chat/services/execution.js';

const [databasePath, stage] = process.argv.slice(2);
if (!databasePath || !['stopping', 'transaction', 'committed'].includes(stage!)) {
  throw new Error('Expected database and crash stage');
}
function notify(message: object): void {
  writeSync(1, JSON.stringify(message) + '\n');
}
function hold(): never {
  notify({ type: 'held', stage });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('Crash hold unexpectedly resumed');
}
if (stage === 'transaction') {
  const original = SqliteTaskStore.prototype.clearUser;
  SqliteTaskStore.prototype.clearUser = function (userId) {
    original.call(this, userId);
    hold();
  };
} else if (stage === 'committed') {
  MemoryTraceStore.prototype.clearChat = function () {
    hold();
  };
} else {
  const original = ChatExecution.prototype.drain;
  ChatExecution.prototype.drain = function () {
    notify({ type: 'held', stage });
    return original.call(this);
  };
}
const api = await openChatApi({
  userId: 'alice',
  port: 0,
  business: { config: loadConfig({ STUDY_DATABASE_PATH: databasePath }), sources: [] },
  ...(stage === 'stopping'
    ? {
        run: async (
          _task: unknown,
          _text: unknown,
          _session: unknown,
          _hooks: unknown,
          signal: AbortSignal,
        ) => {
          notify({ type: 'running' });
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          await new Promise<void>(() => {});
          return { outcome: 'reply' as const, success: false, runtimeReason: 'cancelled' };
        },
      }
    : {}),
});
assertAddress();
function assertAddress(): void {
  const address = api.address;
  if (!address || typeof address === 'string') {
    throw new Error('Missing HTTP address');
  }
  notify({ type: 'ready', port: address.port });
}
