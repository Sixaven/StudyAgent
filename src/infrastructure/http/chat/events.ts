import type { ServerResponse } from 'node:http';
import type { ChatObservation } from '../../../application/chat/ports.js';
import type { ChatQueries } from '../../../application/chat/services/queries.js';
import { isActiveStatus } from '../../../application/chat/contracts.js';
import { messageDto, taskDto } from './dto.js';

/** Ephemeral fanout only; reconnects recover from durable task snapshots. */
export class ChatEvents {
  private readonly listeners = new Map<string, Set<(event: ChatObservation) => void>>();
  private readonly connections = new Set<ServerResponse>();

  constructor(
    private readonly heartbeatMs = 15_000,
    private readonly maxBufferBytes = 256 * 1024,
  ) {}

  publish = (event: ChatObservation): void => {
    for (const listener of this.listeners.get(event.taskId) ?? []) {
      listener(event);
    }
  };

  subscribe(taskId: string, response: ServerResponse, queries: Pick<ChatQueries, 'task'>): void {
    let pending: ChatObservation[] | null = [];
    let pendingBytes = 0;
    let sequence = 0;
    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let initial: ReturnType<ChatQueries['task']>;
    const cleanup = () => {
      closed = true;
      clearInterval(heartbeat);
      const group = this.listeners.get(taskId);
      group?.delete(listener);
      if (group?.size === 0) {
        this.listeners.delete(taskId);
      }
      this.connections.delete(response);
    };
    const write = (frame: string) => {
      if (closed) {
        return;
      }
      if (response.writableLength + Buffer.byteLength(frame) > this.maxBufferBytes) {
        cleanup();
        response.destroy();
        return;
      }
      response.write(frame);
    };
    const send = (type: string, payload: object) => {
      sequence += 1;
      const data = {
        chatId: initial.task.chatId,
        taskId,
        requestId: initial.task.requestId,
        ...payload,
      };
      write(`id: ${sequence}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const deliver = (event: ChatObservation) => {
      if (event.type === 'task_progress') {
        send(event.type, { phase: event.phase });
      } else if (event.type === 'message_saved') {
        if (event.taskRevision > initial.task.revision) {
          send(event.type, {
            message: messageDto(event.message),
            taskRevision: event.taskRevision,
          });
        }
      } else if (event.view.task.revision > initial.task.revision) {
        send(event.type, { task: taskDto(event.view) });
        response.end();
        cleanup();
      }
    };
    const listener = (event: ChatObservation) => {
      if (closed) {
        return;
      }
      if (pending) {
        pendingBytes += Buffer.byteLength(JSON.stringify(event));
        if (pendingBytes > this.maxBufferBytes) {
          cleanup();
          response.destroy();
          return;
        }
        pending.push(event);
      } else {
        deliver(event);
      }
    };
    const group = this.listeners.get(taskId) ?? new Set();
    group.add(listener);
    this.listeners.set(taskId, group);
    response.once('close', cleanup);
    response.once('error', cleanup);
    // Register before taking the synchronous SQLite snapshot. Buffered events
    // already represented by its revision will be discarded below.
    try {
      initial = queries.task(taskId);
    } catch (error) {
      cleanup();
      throw error;
    }
    if (closed) {
      return;
    }
    this.connections.add(response);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('X-Accel-Buffering', 'no');
    send('task_snapshot', { task: taskDto(initial) });
    if (!isActiveStatus(initial.task.status)) {
      response.end();
      cleanup();
      return;
    }
    const buffered = pending;
    pending = null;
    for (const event of buffered) {
      deliver(event);
    }
    if (!closed) {
      heartbeat = setInterval(() => write(': heartbeat\n\n'), this.heartbeatMs);
      heartbeat.unref();
    }
  }

  close(): void {
    for (const response of this.connections) {
      response.destroy();
    }
    this.connections.clear();
    this.listeners.clear();
  }
}
