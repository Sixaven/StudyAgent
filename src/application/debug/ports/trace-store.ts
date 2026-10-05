import type { DebugEventRecord, DebugModelCallRead, DebugTraceInfo } from '../contracts/trace.js';
export interface TraceScope {
  userId: string;
  chatId: string;
  taskId: string;
}
export interface TraceSnapshot extends DebugTraceInfo {
  events: DebugEventRecord[];
  calls: DebugModelCallRead[];
  modelCallsTruncated: boolean;
}
export interface DebugTraceStore {
  begin(scope: TraceScope): void;
  append(scope: TraceScope, event: Omit<DebugEventRecord, 'eventId'>): void;
  call(scope: TraceScope, call: DebugModelCallRead): void;
  read(scope: TraceScope): TraceSnapshot;
  clearChat(userId: string, chatId: string): void;
}
