import type { DebugConfig } from '../../bootstrap/debug/config.js';
import { utf8Preview } from './model-preview.js';
import type {
  DebugTraceStore,
  TraceScope,
  TraceSnapshot,
} from '../../application/debug/ports/trace-store.js';
import type {
  DebugEventRecord,
  DebugModelCallRead,
} from '../../application/debug/contracts/trace.js';
interface Entry {
  scope: TraceScope;
  events: DebugEventRecord[];
  calls: DebugModelCallRead[];
  next: number;
  dropped: number;
  callsTruncated: boolean;
}
export class MemoryTraceStore implements DebugTraceStore {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly config: DebugConfig) {}
  private key(scope: TraceScope): string {
    return JSON.stringify([scope.userId, scope.chatId, scope.taskId]);
  }
  begin(scope: TraceScope): void {
    const key = this.key(scope);
    if (this.entries.has(key)) {
      return;
    }
    this.entries.set(key, {
      scope: { ...scope },
      events: [],
      calls: [],
      next: 1,
      dropped: 0,
      callsTruncated: false,
    });
    const own = [...this.entries].filter(([, entry]) => entry.scope.userId === scope.userId);
    while (own.length > this.config.maxTasksPerUser) {
      this.entries.delete(own.shift()![0]);
    }
  }
  append(scope: TraceScope, event: Omit<DebugEventRecord, 'eventId'>): void {
    const entry = this.entries.get(this.key(scope));
    if (!entry) {
      return;
    }
    const record = { ...structuredClone(event), eventId: entry.next++ };
    const maximum = this.config.maxEventPageBytes - 2048;
    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > maximum) {
      record.summary = utf8Preview(record.summary, 256).text;
      if (record.tool) {
        record.tool.inputSummary = utf8Preview(record.tool.inputSummary, 256).text;
        if (record.tool.outputSummary !== null) {
          record.tool.outputSummary = utf8Preview(record.tool.outputSummary, 256).text;
        }
        record.tool.truncated = true;
        while (
          record.tool.evidence.length > 0 &&
          Buffer.byteLength(JSON.stringify(record), 'utf8') > maximum
        ) {
          record.tool.evidence.pop();
        }
      }
    }
    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > maximum) {
      entry.dropped++;
      return;
    }
    entry.events.push(record);
    while (entry.events.length > this.config.maxEventsPerTask) {
      entry.events.shift();
      entry.dropped++;
    }
    this.bound(entry);
  }
  call(scope: TraceScope, call: DebugModelCallRead): void {
    const entry = this.entries.get(this.key(scope));
    if (!entry) {
      return;
    }
    const at = entry.calls.findIndex((item) => item.call.callId === call.call.callId);
    if (at >= 0) {
      entry.calls.splice(at, 1, structuredClone(call));
    } else {
      entry.calls.push(structuredClone(call));
    }
    while (entry.calls.length > Math.min(500, this.config.maxEventsPerTask)) {
      entry.calls.shift();
      entry.callsTruncated = true;
    }
    this.bound(entry);
  }
  private bound(entry: Entry): void {
    const size = () =>
      Buffer.byteLength(JSON.stringify({ events: entry.events, calls: entry.calls }), 'utf8');
    while (size() > this.config.maxBytesPerTask && (entry.events.length || entry.calls.length)) {
      if (entry.events.length) {
        entry.events.shift();
        entry.dropped++;
      } else {
        entry.calls.shift();
        entry.callsTruncated = true;
      }
    }
  }
  read(scope: TraceScope): TraceSnapshot {
    const entry = this.entries.get(this.key(scope));
    return structuredClone(
      entry
        ? {
            traceAvailability: 'available',
            traceUnavailableReason: null,
            firstAvailableEventId: entry.events[0]?.eventId ?? null,
            droppedEventCount: entry.dropped,
            truncated: entry.dropped > 0 || entry.callsTruncated,
            events: entry.events,
            calls: entry.calls,
            modelCallsTruncated: entry.callsTruncated,
          }
        : {
            traceAvailability: 'unavailable',
            traceUnavailableReason: 'expired_or_restarted',
            firstAvailableEventId: null,
            droppedEventCount: 0,
            truncated: false,
            events: [],
            calls: [],
            modelCallsTruncated: false,
          },
    );
  }
  clearChat(userId: string, chatId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.scope.userId === userId && entry.scope.chatId === chatId) {
        this.entries.delete(key);
      }
    }
  }
}
