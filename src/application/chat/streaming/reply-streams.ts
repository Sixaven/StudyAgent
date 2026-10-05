import { randomUUID } from 'node:crypto';
import type {
  ReplyDiscardReason,
  ReplyPreview,
  ReplyPreviewInput,
  ReplyStreamEvent,
  StreamSnapshot,
} from './contracts.js';

export interface ReplyStreamsOptions {
  readonly flushIntervalMs?: number;
  readonly maxPreviewBytes?: number;
  readonly maxTaskBytes?: number;
}

interface DraftState {
  published: ReplyPreview;
  publishedBytes: number;
  pendingText: string | null;
  pendingBytes: number;
}

interface TaskStreams {
  revision: number;
  frozen: boolean;
  drafts: Map<string, DraftState>;
  endedSources: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Published previews are the snapshot baseline; buffered text never changes that baseline. */
export class ReplyStreams {
  private readonly tasks = new Map<string, TaskStreams>();
  private readonly flushIntervalMs: number;
  private readonly maxPreviewBytes: number;
  private readonly maxTaskBytes: number;
  private closed = false;

  constructor(
    private readonly observe: (event: ReplyStreamEvent) => void,
    options: ReplyStreamsOptions = {},
  ) {
    this.flushIntervalMs = options.flushIntervalMs ?? 100;
    this.maxPreviewBytes = options.maxPreviewBytes ?? 128 * 1024;
    this.maxTaskBytes = options.maxTaskBytes ?? 512 * 1024;
    for (const limit of [this.flushIntervalMs, this.maxPreviewBytes, this.maxTaskBytes]) {
      if (!Number.isSafeInteger(limit) || limit <= 0) {
        throw new RangeError('Reply stream limits must be positive safe integers');
      }
    }
  }

  start(taskId: string): void {
    if (this.closed || this.tasks.has(taskId)) {
      return;
    }
    if (!taskId.trim()) {
      throw new Error('Reply stream task identity is required');
    }
    this.tasks.set(taskId, {
      revision: 0,
      frozen: false,
      drafts: new Map(),
      endedSources: new Set(),
      timer: null,
    });
  }

  update(taskId: string, input: ReplyPreviewInput): string | null {
    const task = this.tasks.get(taskId);
    if (!task || task.frozen || task.endedSources.has(input.sourceId)) {
      return null;
    }
    if (!input.sourceId.trim() || !Number.isSafeInteger(input.order) || input.order < 0) {
      this.discard(taskId, input.sourceId, 'invalid_generation');
      return null;
    }

    const draft = task.drafts.get(input.sourceId);
    if (!draft && [...task.drafts.values()].some((item) => item.published.order === input.order)) {
      this.discard(taskId, input.sourceId, 'invalid_generation');
      return null;
    }
    if (draft && draft.published.order !== input.order) {
      this.discard(taskId, input.sourceId, 'invalid_generation');
      return null;
    }
    if (!draft && input.text.length === 0) {
      return null;
    }
    const textBytes = Buffer.byteLength(input.text, 'utf8');
    let nextTaskBytes = this.cachedBytes(task) + textBytes;
    if (draft) {
      nextTaskBytes -= draft.pendingBytes;
      if (input.text === draft.published.text) {
        nextTaskBytes -= textBytes;
      }
    }
    if (textBytes > this.maxPreviewBytes || nextTaskBytes > this.maxTaskBytes) {
      this.discard(taskId, input.sourceId, 'preview_unavailable');
      return null;
    }

    if (!draft) {
      task.revision += 1;
      const published: ReplyPreview = {
        draftId: randomUUID(),
        order: input.order,
        text: input.text,
        revision: task.revision,
      };
      task.drafts.set(input.sourceId, {
        published,
        publishedBytes: textBytes,
        pendingText: null,
        pendingBytes: 0,
      });
      this.publish({
        type: 'reply_preview',
        taskId,
        streamRevision: task.revision,
        preview: published,
      });
      return published.draftId;
    }

    if (input.text === draft.published.text) {
      draft.pendingText = null;
      draft.pendingBytes = 0;
      this.cancelIdleTimer(task);
    } else {
      draft.pendingText = input.text;
      draft.pendingBytes = textBytes;
      this.schedule(taskId, task);
    }
    return draft.published.draftId;
  }

  discard(taskId: string, sourceId: string, reason: ReplyDiscardReason): void {
    const task = this.tasks.get(taskId);
    if (!task) {
      return;
    }
    task.endedSources.add(sourceId);
    const draft = task.drafts.get(sourceId);
    if (!draft) {
      return;
    }
    task.drafts.delete(sourceId);
    task.revision += 1;
    this.cancelIdleTimer(task);
    this.publish({
      type: 'reply_discarded',
      taskId,
      streamRevision: task.revision,
      draftId: draft.published.draftId,
      reason,
    });
  }

  commit(
    taskId: string,
    sourceId: string,
  ): {
    streamRevision: number;
    committedDraftId: string | null;
  } {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { streamRevision: 0, committedDraftId: null };
    }
    task.endedSources.add(sourceId);
    const draft = task.drafts.get(sourceId);
    if (!draft) {
      return { streamRevision: task.revision, committedDraftId: null };
    }
    task.drafts.delete(sourceId);
    task.revision += 1;
    this.cancelIdleTimer(task);
    return { streamRevision: task.revision, committedDraftId: draft.published.draftId };
  }

  snapshot(taskId: string): StreamSnapshot {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { streamRevision: 0, previews: [] };
    }
    const previews = [...task.drafts.values()]
      .map((draft) => ({ ...draft.published }))
      .sort((left, right) => left.order - right.order);
    return { streamRevision: task.revision, previews };
  }

  freeze(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) {
      return;
    }
    task.frozen = true;
    this.clearTimer(task);
    for (const draft of task.drafts.values()) {
      draft.pendingText = null;
      draft.pendingBytes = 0;
    }
  }

  finish(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) {
      return;
    }
    this.clearTimer(task);
    task.drafts.clear();
    task.endedSources.clear();
    this.tasks.delete(taskId);
  }

  clearFinished(): void {
    // Reset calls this only after execution has drained. A finished task cannot accept late updates.
    for (const taskId of this.tasks.keys()) {
      this.finish(taskId);
    }
  }

  close(): void {
    this.closed = true;
    for (const taskId of this.tasks.keys()) {
      this.finish(taskId);
    }
  }

  private cachedBytes(task: TaskStreams): number {
    let bytes = 0;
    for (const draft of task.drafts.values()) {
      bytes += draft.publishedBytes + draft.pendingBytes;
    }
    return bytes;
  }

  private schedule(taskId: string, task: TaskStreams): void {
    if (task.timer !== null) {
      return;
    }
    task.timer = setTimeout(() => {
      task.timer = null;
      this.flush(taskId, task);
    }, this.flushIntervalMs);
    task.timer.unref?.();
  }

  private flush(taskId: string, task: TaskStreams): void {
    const sources = [...task.drafts.entries()].sort(
      (left, right) => left[1].published.order - right[1].published.order,
    );
    for (const [sourceId, draft] of sources) {
      if (this.tasks.get(taskId) !== task || task.frozen) {
        return;
      }
      if (task.drafts.get(sourceId) !== draft || draft.pendingText === null) {
        continue;
      }
      task.revision += 1;
      draft.published = {
        ...draft.published,
        text: draft.pendingText,
        revision: task.revision,
      };
      draft.publishedBytes = draft.pendingBytes;
      draft.pendingText = null;
      draft.pendingBytes = 0;
      this.publish({
        type: 'reply_preview',
        taskId,
        streamRevision: task.revision,
        preview: draft.published,
      });
    }
  }

  private cancelIdleTimer(task: TaskStreams): void {
    const hasPending = [...task.drafts.values()].some((draft) => draft.pendingText !== null);
    if (!hasPending) {
      this.clearTimer(task);
    }
  }

  private clearTimer(task: TaskStreams): void {
    if (task.timer !== null) {
      clearTimeout(task.timer);
      task.timer = null;
    }
  }

  private publish(event: ReplyStreamEvent): void {
    try {
      this.observe(structuredClone(event));
    } catch {
      // Preview observers cannot retry model calls or undo a committed business result.
    }
  }
}
