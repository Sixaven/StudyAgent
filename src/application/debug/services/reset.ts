import {
  DebugError,
  type ResetInput,
  type ResetCompleted,
  type ResetRunning,
} from '../contracts/reset.js';
import type { DebugResetUnit, DebugExecutionBarrier } from '../ports/reset.js';
interface Pending {
  input: ResetInput;
  phase: ResetRunning['phase'];
  promise: Promise<ResetCompleted>;
}
export class DebugResetService {
  private active: Pending | null = null;
  private closing = false;
  private barrierOwned = false;
  constructor(
    private readonly unit: DebugResetUnit,
    private readonly barrier: DebugExecutionBarrier,
    private readonly clearCache: (oldChatId: string) => void,
  ) {}
  lookup(requestId: string): ResetCompleted | ResetRunning {
    const saved = this.unit.receipt(requestId);
    if (saved) {
      return saved;
    }
    if (this.active?.input.requestId === requestId) {
      return { ...this.active.input, status: 'running', phase: this.active.phase };
    }
    throw new DebugError(404, 'reset_receipt_not_found', '没有找到此重置回执。');
  }
  start(input: ResetInput): Promise<ResetCompleted> {
    if (this.closing) {
      throw new DebugError(503, 'unavailable', '服务正在关闭。');
    }
    const saved = this.unit.receipt(input.requestId);
    if (saved) {
      this.assertSame(saved.previousChatId, input.expectedChatId);
      return Promise.resolve(saved);
    }
    if (this.active) {
      if (this.active.input.requestId !== input.requestId) {
        throw new DebugError(409, 'reset_in_progress', '已有重置正在进行。');
      }
      this.assertSame(this.active.input.expectedChatId, input.expectedChatId);
      return this.active.promise;
    }
    if (this.unit.currentChatId() !== input.expectedChatId) {
      throw new DebugError(409, 'stale_chat', '聊天身份已过期。');
    }
    if (!this.barrierOwned) {
      this.barrier.block();
      this.barrierOwned = true;
    }
    // Deferred microtask ensures registration and identity are visible before drain starts.
    let pending: Pending;
    const promise = Promise.resolve().then(async () => {
      let drained = false;
      try {
        await this.barrier.drain();
        drained = true;
        pending.phase = 'clearing';
        const receipt = this.unit.commit(pending.input);
        try {
          this.clearCache(receipt.previousChatId);
        } catch {
          /* receipt is already durable */
        }
        return receipt;
      } catch (error) {
        if (error instanceof DebugError) {
          throw error;
        }
        throw new DebugError(503, 'unavailable', '重置未完成，请使用原请求核对或重试。');
      } finally {
        if (drained) {
          this.barrier.release();
          this.barrierOwned = false;
        }
        if (this.active === pending) {
          this.active = null;
        }
      }
    });
    pending = { input: { ...input }, phase: 'stopping', promise };
    this.active = pending;
    void promise.catch(() => {});
    return promise;
  }
  async wait(input: ResetInput, timeoutMs = 15000): Promise<ResetCompleted> {
    const pending = this.start(input);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new DebugError(503, 'reset_wait_timeout', '等待重置完成超时，请继续核对回执。'),
              ),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async shutdown(): Promise<void> {
    this.closing = true;
    await this.active?.promise.catch(() => {});
  }
  private assertSame(original: string, expected: string): void {
    if (original !== expected) {
      throw new DebugError(409, 'request_conflict', '同一请求 ID 的正文不一致。');
    }
  }
}
