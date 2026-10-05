import type { ServerResponse } from 'node:http';
import type { ChatObservation } from '../../../application/chat/ports.js';
import type { ChatQueries } from '../../../application/chat/services/queries.js';
import { isActiveStatus } from '../../../application/chat/contracts.js';
import { messageDto, taskDto } from './dto.js';

export const SSE_MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const SSE_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/** Ephemeral fanout; reconnects recover formal messages and current reply previews. */
export class ChatEvents {
  private readonly listeners = new Map<string, Set<(event: ChatObservation) => void>>();
  private readonly connections = new Set<ServerResponse>();
  private readonly connectionChats = new Map<ServerResponse, string>();

  constructor(
    private readonly heartbeatMs = 15_000,
    private readonly maxBufferBytes = SSE_MAX_BUFFER_BYTES,
    private readonly maxFrameBytes = SSE_MAX_FRAME_BYTES,
  ) {}

  publish = (event: ChatObservation): void => {
    for (const listener of this.listeners.get(event.taskId) ?? []) {
      try {
        listener(event);
      } catch {
        // One failed connection must not prevent delivery to other subscribers.
      }
    }
  };

  subscribe(taskId: string, response: ServerResponse, queries: Pick<ChatQueries, 'task'>): void {
    let pending: ChatObservation[] | null = [];
    let pendingBytes = 0;
    let sequence = 0;
    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let initial: ReturnType<ChatQueries['task']>;
    let snapshotStreamRevision = 0;
    let streamRevision = 0;
    const deliveredMessages = new Set<string>();
    const deliveredAssociations = new Set<string>();
    const cleanup = () => {
      closed = true;
      clearInterval(heartbeat);
      const group = this.listeners.get(taskId);
      group?.delete(listener);
      if (group?.size === 0) {
        this.listeners.delete(taskId);
      }
      this.connections.delete(response);
      this.connectionChats.delete(response);
    };
    const disconnect = () => {
      cleanup();
      try {
        response.destroy();
      } catch {
        // Socket teardown failures cannot change execution or other subscriptions.
      }
    };
    const write = (frame: string) => {
      if (closed) {
        return;
      }
      const bytes = Buffer.byteLength(frame);
      if (bytes > this.maxFrameBytes || response.writableLength + bytes > this.maxBufferBytes) {
        disconnect();
        return;
      }
      try {
        response.write(frame);
      } catch {
        disconnect();
      }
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
      if (closed || event.taskId !== taskId) {
        return;
      }
      if (event.type === 'task_progress') {
        send(event.type, { phase: event.phase });
      } else if (event.type === 'reply_preview' || event.type === 'reply_discarded') {
        // A persistent task version does not increase with generated text. The
        // in-memory revision is the baseline for preview coverage and ordering.
        if (
          !Number.isSafeInteger(event.streamRevision) ||
          event.streamRevision <= streamRevision ||
          (event.type === 'reply_preview' && event.preview.revision !== event.streamRevision)
        ) {
          return;
        }
        streamRevision = event.streamRevision;
        if (event.type === 'reply_preview') {
          send(event.type, {
            taskRevision: event.taskRevision,
            streamRevision: event.streamRevision,
            preview: event.preview,
          });
        } else {
          send(event.type, {
            taskRevision: event.taskRevision,
            streamRevision: event.streamRevision,
            draftId: event.draftId,
            reason: event.reason,
          });
        }
      } else if (event.type === 'message_saved') {
        if (event.message.chatId !== initial.task.chatId) {
          return;
        }
        const savedStreamRevision = event.streamRevision ?? 0;
        const committedDraftId = event.committedDraftId ?? null;
        const newAssociation =
          committedDraftId !== null &&
          savedStreamRevision > snapshotStreamRevision &&
          !deliveredAssociations.has(committedDraftId);
        const uncoveredMessage = !deliveredMessages.has(event.message.id);
        if (event.taskRevision > initial.task.revision || uncoveredMessage || newAssociation) {
          deliveredMessages.add(event.message.id);
          if (committedDraftId !== null) {
            deliveredAssociations.add(committedDraftId);
          }
          streamRevision = Math.max(streamRevision, savedStreamRevision);
          send(event.type, {
            message: messageDto(event.message),
            taskRevision: event.taskRevision,
            streamRevision: savedStreamRevision,
            committedDraftId,
          });
        }
      } else if (
        event.view.task.taskId === taskId &&
        !isActiveStatus(event.view.task.status) &&
        event.view.task.revision > initial.task.revision
      ) {
        send(event.type, { task: taskDto(event.view) });
        response.end();
        cleanup();
      }
    };
    const listener = (event: ChatObservation) => {
      if (closed) {
        return;
      }
      try {
        if (pending) {
          pendingBytes += Buffer.byteLength(JSON.stringify(event));
          if (pendingBytes > this.maxBufferBytes) {
            disconnect();
            return;
          }
          pending.push(event);
        } else {
          deliver(event);
        }
      } catch {
        disconnect();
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
      if (initial.task.taskId !== taskId) {
        throw new Error('Snapshot belongs to another task');
      }
      snapshotStreamRevision = initial.streamRevision ?? 0;
      streamRevision = snapshotStreamRevision;
      for (const message of initial.savedMessages) {
        deliveredMessages.add(message.id);
      }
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
    this.connectionChats.set(response, initial.task.chatId);
    send('task_snapshot', { task: taskDto(initial) });
    if (closed) {
      return;
    }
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

  clearChat(chatId: string): void {
    for (const [response, current] of this.connectionChats) {
      if (current === chatId) {
        response.destroy();
        this.connections.delete(response);
        this.connectionChats.delete(response);
      }
    }
  }

  close(): void {
    for (const response of this.connections) {
      try {
        response.destroy();
      } catch {
        // Keep closing all connections even if one socket rejects teardown.
      }
    }
    this.connections.clear();
    this.connectionChats.clear();
    this.listeners.clear();
  }
}
