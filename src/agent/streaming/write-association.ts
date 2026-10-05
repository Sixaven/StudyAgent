import type { ChatMessage, MessageLink } from '../../business/learning/domain/chat.js';
import type { ExternalTask } from '../../application/chat/contracts.js';
import type { ExecutionHooks } from '../../application/chat/services/execution.js';
import type { ChatBusiness } from '../chat/contracts.js';
import {
  observeSafely,
  type LearningWriteAssociation,
  type LearningWriteObserver,
  type ReplyObserver,
  type ReplySource,
} from './contracts.js';

interface PendingWrite {
  association: LearningWriteAssociation;
  source: ReplySource;
  existing: string | null;
}

interface StepWrite {
  operationId: string;
  sessionId: string;
  stepId: string;
  kind: 'step' | 'evaluation';
}

/** Associates only an exact business relation, never text equality or message recency. */
export function createWriteAssociation(
  business: ChatBusiness,
  task: ExternalTask,
  hooks: ExecutionHooks,
) {
  const sources = new Map<string, ReplySource>();
  const pending = new Map<string, PendingWrite>();
  const closed = new Set<string>();

  function callKey(input: {
    runtimeTaskId?: string;
    round: number;
    callId: string | null;
  }): string {
    return JSON.stringify([input.runtimeTaskId, input.round, input.callId]);
  }

  function discard(
    source: ReplySource,
    reason: Parameters<NonNullable<ReplyObserver['discard']>>[1],
  ): void {
    if (!closed.has(source.sourceId)) {
      closed.add(source.sourceId);
      sources.delete(callKey(source));
      pending.delete(callKey(source));
      observeSafely(() => hooks.discardPreview?.(source.sourceId, reason));
    }
  }

  const observer: ReplyObserver = {
    preview(source, text) {
      if (!closed.has(source.sourceId)) {
        observeSafely(() =>
          hooks.preview?.({ sourceId: source.sourceId, order: source.order, text }),
        );
      }
    },
    bound(source) {
      if (!closed.has(source.sourceId)) {
        sources.set(callKey(source), source);
      }
    },
    discard,
  };

  function selectMessage(
    association: LearningWriteAssociation,
    messages: readonly ChatMessage[],
    links: readonly MessageLink[],
  ): string | null {
    const linkedIds = new Set(
      links
        .filter(
          (link) =>
            link.sessionId === association.sessionId &&
            link.kind === association.kind &&
            (!association.stepId || link.stepId === association.stepId),
        )
        .map((link) => link.messageId),
    );
    const candidates = messages.filter(
      (message) => message.role === 'assistant' && linkedIds.has(message.id),
    );
    const ids = new Set(candidates.map((message) => message.id));
    if (ids.size !== 1) {
      return null;
    }
    return [...ids][0]!;
  }

  function operationResult(association: LearningWriteAssociation) {
    if (association.operationId === null) {
      return null;
    }
    const resourceId = association.kind === 'step' ? association.sessionId : association.stepId;
    if (!resourceId) {
      return null;
    }
    return business.messages.getArtifacts({
      userId: task.userId,
      chatId: task.chatId,
      key: {
        kind: 'operation',
        resourceId,
        action: association.kind === 'step' ? 'append_step' : 'submit_answer',
        operationId: association.operationId,
      },
    });
  }

  function existingMessage(association: LearningWriteAssociation): string | null {
    const artifacts = operationResult(association);
    if (artifacts) {
      const messageId = selectMessage(association, artifacts.messages, artifacts.links);
      if (messageId || !association.reused) {
        return messageId;
      }
    }
    if (!association.reused || !association.stepId) {
      return null;
    }
    let beforeSequence: number | undefined;
    do {
      const page = business.messages.getMessages({
        userId: task.userId,
        chatId: task.chatId,
        limit: 100,
        ...(beforeSequence !== undefined ? { beforeSequence } : {}),
      });
      const messageId = selectMessage(association, page.messages, page.links);
      if (messageId) {
        return messageId;
      }
      beforeSequence = page.nextBeforeSequence ?? undefined;
    } while (beforeSequence !== undefined);
    return null;
  }

  function deliver(source: ReplySource, messageId: string, reused: boolean): void {
    if (closed.has(source.sourceId)) {
      return;
    }
    if (reused) {
      discard(source, 'superseded');
      observeSafely(() => {
        for (const key of [
          { kind: 'task' as const, id: task.taskId },
          { kind: 'request' as const, id: task.requestId },
        ]) {
          business.messages.linkArtifacts({
            userId: task.userId,
            chatId: task.chatId,
            operationId: task.requestId + ':reuse:' + messageId + ':' + key.kind + ':' + key.id,
            key,
            messageIds: [messageId],
          });
        }
      });
      observeSafely(() => hooks.saved());
    } else {
      closed.add(source.sourceId);
      sources.delete(callKey(source));
      pending.delete(callKey(source));
      observeSafely(() => hooks.saved({ sourceId: source.sourceId, messageId }));
    }
  }

  const writes: LearningWriteObserver = {
    beforeWrite(association) {
      const source = sources.get(callKey(association));
      if (!source) {
        return;
      }
      try {
        // A replay can return the first write's result and artifact usage unchanged.
        const existing = existingMessage(association);
        pending.set(callKey(association), { association, source, existing });
      } catch {
        discard(source, 'preview_unavailable');
      }
    },
    saved(association) {
      const write = pending.get(callKey(association));
      if (!write) {
        return;
      }
      try {
        const messageId = existingMessage(association);
        if (messageId) {
          deliver(write.source, messageId, association.reused || write.existing === messageId);
        } else {
          discard(write.source, 'preview_unavailable');
        }
      } catch {
        discard(write.source, 'preview_unavailable');
      }
    },
  };

  function stepSaved(input: StepWrite, messages: readonly ChatMessage[]): void {
    const write = [...pending.values()].find(
      (value) =>
        value.association.operationId === input.operationId &&
        value.association.sessionId === input.sessionId &&
        value.association.kind === input.kind,
    );
    if (!write) {
      observeSafely(() => hooks.saved());
      return;
    }
    try {
      const association = { ...write.association, stepId: input.stepId };
      const artifacts = operationResult(association);
      const messageId = artifacts ? selectMessage(association, messages, artifacts.links) : null;
      if (messageId) {
        deliver(write.source, messageId, write.association.reused || write.existing === messageId);
        return;
      }
    } catch {
      // The business transaction already committed; only this preview is unavailable.
    }
    discard(write.source, 'preview_unavailable');
    observeSafely(() => hooks.saved());
  }

  function assistantExists(operationId: string): boolean | null {
    try {
      const result = business.messages.getArtifacts({
        userId: task.userId,
        chatId: task.chatId,
        key: {
          kind: 'operation',
          resourceId: task.chatId,
          action: 'append_assistant',
          operationId,
        },
      });
      return result.messages.some((message) => message.role === 'assistant');
    } catch {
      return null;
    }
  }

  function assistantSaved(
    source: ReplySource,
    message: ChatMessage,
    existed: boolean | null,
  ): void {
    if (existed === null || message.role !== 'assistant') {
      discard(source, 'preview_unavailable');
      observeSafely(() => hooks.saved());
      return;
    }
    deliver(source, message.id, existed);
  }

  return { observer, writes, stepSaved, assistantExists, assistantSaved };
}

export type WriteAssociation = ReturnType<typeof createWriteAssociation>;
