import type { ResetInput, ResetCompleted } from '../contracts/reset.js';
export interface DebugResetUnit {
  receipt(requestId: string): ResetCompleted | null;
  currentChatId(): string;
  commit(input: ResetInput): ResetCompleted;
}
export interface DebugExecutionBarrier {
  block(): void;
  drain(): Promise<void>;
  release(): void;
}
