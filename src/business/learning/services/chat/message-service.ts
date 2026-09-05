import {
  BusinessError,
  utcTimestamp,
  type Clock,
  type IdGenerator,
} from '../../../shared/contracts.js';
import type { Evidence } from '../../../knowledge/domain/models.js';
import type { ReferenceValidator } from '../../../knowledge/services/reference-service.js';
import type {
  ArtifactKey,
  ChatMessage,
  ChatScope,
  MessageLink,
  MessageOrigin,
} from '../../domain/chat.js';
import type { LearningUnitOfWork, LearningWork } from '../../ports/learning-unit-of-work.js';
import { canonical, requireSession, requireText } from '../service-support.js';
import { validateReferences } from '../session/step-service.js';

export interface MessageInput extends ChatScope {
  operationId: string;
  content: string;
  requestId?: string;
  taskId?: string;
  draftId?: string;
  context?: { sessionId: string; stepId?: string };
}

export interface AssistantMessageInput extends MessageInput {
  references: readonly Evidence[];
}

export const localOrigin: MessageOrigin = {
  kind: 'local',
  requestId: null,
  taskId: null,
  draftId: null,
};

export function messageOrigin(
  input: Pick<MessageInput, 'requestId' | 'taskId' | 'draftId'>,
): MessageOrigin {
  for (const value of [input.requestId, input.taskId, input.draftId]) {
    if (value !== undefined) {
      requireText(value, 'message correlation');
    }
  }
  return {
    kind: 'interaction',
    requestId: input.requestId ?? null,
    taskId: input.taskId ?? null,
    draftId: input.draftId ?? null,
  };
}

export function validateArtifactKey(key: ArtifactKey): void {
  if (key.kind === 'operation') {
    requireText(key.resourceId, 'resourceId');
    requireText(key.action, 'action');
    requireText(key.operationId, 'operationId');
  } else if (key.kind === 'request' || key.kind === 'task') {
    requireText(key.id, 'artifact id');
  } else {
    throw new BusinessError('invalid_input', 'Unknown artifact key');
  }
}

export class MessageService {
  constructor(
    readonly unit: LearningUnitOfWork,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly references?: ReferenceValidator,
  ) {}

  getOrCreate(userId: string) {
    return this.unit.run((work) => this.getOrCreateInTransaction(work, userId));
  }

  getOrCreateInTransaction(work: LearningWork, userId: string) {
    requireText(userId, 'userId');
    const existing = work.chat.getChat(userId);
    if (existing) {
      return existing;
    }
    const chat = { id: this.ids.next(), userId, nextSequence: 1, version: 0 };
    work.chat.insertChat(chat);
    return chat;
  }

  requireChat(work: LearningWork, scope: ChatScope) {
    requireText(scope.userId, 'userId');
    requireText(scope.chatId, 'chatId');
    const chat = work.chat.getChat(scope.userId);
    if (!chat || chat.id !== scope.chatId) {
      throw new BusinessError('not_found', 'Chat not found');
    }
    return chat;
  }

  requireMessage(work: LearningWork, scope: ChatScope, messageId: string): ChatMessage {
    this.requireChat(work, scope);
    requireText(messageId, 'messageId');
    const message = work.chat.getMessage(scope, messageId);
    if (!message) {
      throw new BusinessError('not_found', 'Message not found');
    }
    return message;
  }

  operation<T>(
    work: LearningWork,
    scope: ChatScope,
    key: string,
    input: unknown,
    action: () => T,
  ): T {
    this.requireChat(work, scope);
    const fingerprint = canonical(input);
    const saved = work.chat.getOperation(scope, key);
    if (saved) {
      if (saved.fingerprint !== fingerprint) {
        throw new BusinessError('conflict', 'Message operation was used with different input');
      }
      return saved.result as T;
    }
    const result = action();
    work.chat.saveOperation(scope, key, fingerprint, result);
    return result;
  }

  appendUser(input: MessageInput): ChatMessage {
    return this.unit.run((work) => this.appendUserInTransaction(work, input));
  }

  appendUserInTransaction(work: LearningWork, input: MessageInput): ChatMessage {
    requireText(input.content, 'content');
    if ([...input.content].length > 2000) {
      throw new BusinessError('invalid_input', 'User message exceeds 2000 Unicode code points');
    }
    return this.appendInTransaction(work, input, 'user', []);
  }

  appendAssistant(input: AssistantMessageInput): ChatMessage {
    return this.unit.run((work) => this.appendAssistantInTransaction(work, input));
  }

  appendAssistantInTransaction(work: LearningWork, input: AssistantMessageInput): ChatMessage {
    return this.appendInTransaction(work, input, 'assistant', input.references);
  }

  private appendInTransaction(
    work: LearningWork,
    input: MessageInput,
    role: ChatMessage['role'],
    references: readonly Evidence[],
  ): ChatMessage {
    requireText(input.operationId, 'operationId');
    requireText(input.content, 'content');
    const origin = messageOrigin(input);
    return this.operation(
      work,
      input,
      canonical(['message', role, input.operationId]),
      { ...input, references },
      () => {
        validateReferences(references);
        if (references.length > 5) {
          throw new BusinessError('invalid_input', 'At most five references per message');
        }
        for (const reference of references) {
          this.references?.validate(reference);
        }
        const message = work.chat.insertMessage(
          input,
          {
            id: this.ids.next(),
            chatId: input.chatId,
            role,
            format: role === 'user' ? 'plain' : 'markdown',
            content: input.content,
            createdAt: utcTimestamp(this.clock.now()),
            references: structuredClone(references),
            origin,
          },
          null,
        );
        if (input.context) {
          this.linkContext(work, input, message.id, input.context);
        }
        this.correlate(work, input, message.id, origin, 'created');
        work.chat.insertArtifact(input, {
          key: {
            kind: 'operation',
            resourceId: input.chatId,
            action: `append_${role}`,
            operationId: input.operationId,
          },
          messageId: message.id,
          usage: 'created',
        });
        return message;
      },
    );
  }

  linkContext(
    work: LearningWork,
    scope: ChatScope,
    messageId: string,
    context: { sessionId: string; stepId?: string },
  ): void {
    this.requireMessage(work, scope, messageId);
    requireSession(work.learning, scope.userId, context.sessionId);
    work.chat.insertLink(scope, {
      messageId,
      sessionId: context.sessionId,
      stepId: context.stepId ?? null,
      kind: 'context',
    });
  }

  correlate(
    work: LearningWork,
    scope: ChatScope,
    messageId: string,
    origin: MessageOrigin,
    usage: 'created' | 'referenced',
    operation?: ArtifactKey,
  ): void {
    const keys: ArtifactKey[] = [];
    if (origin.requestId !== null) {
      keys.push({ kind: 'request', id: origin.requestId });
    }
    if (origin.taskId !== null) {
      keys.push({ kind: 'task', id: origin.taskId });
    }
    if (operation) {
      keys.push(operation);
    }
    for (const key of keys) {
      validateArtifactKey(key);
      work.chat.insertArtifact(scope, { key, messageId, usage });
    }
  }

  /** Internal projection: text/time come from immutable learning facts, not a model. */
  saveFact(
    work: LearningWork,
    scope: ChatScope,
    sourceKey: string,
    message: Omit<ChatMessage, 'id' | 'chatId' | 'sequence'>,
    link: Omit<MessageLink, 'messageId'>,
  ) {
    this.requireChat(work, scope);
    const existing = work.chat.getBySource(scope, sourceKey);
    const saved =
      existing ??
      work.chat.insertMessage(
        scope,
        { ...message, id: this.ids.next(), chatId: scope.chatId },
        sourceKey,
      );
    work.chat.insertLink(scope, { ...link, messageId: saved.id });
    return { message: saved, created: existing === null };
  }

  linkArtifacts(
    input: ChatScope & { operationId: string; key: ArtifactKey; messageIds: readonly string[] },
  ): readonly ChatMessage[] {
    return this.unit.run((work) => this.linkArtifactsInTransaction(work, input));
  }

  linkArtifactsInTransaction(
    work: LearningWork,
    input: ChatScope & { operationId: string; key: ArtifactKey; messageIds: readonly string[] },
  ): readonly ChatMessage[] {
    requireText(input.operationId, 'operationId');
    validateArtifactKey(input.key);
    if (!Array.isArray(input.messageIds) || input.messageIds.length === 0) {
      throw new BusinessError('invalid_input', 'At least one saved message is required');
    }
    return this.operation(
      work,
      input,
      canonical(['link_artifacts', input.operationId]),
      input,
      () =>
        input.messageIds.map((id) => {
          const message = this.requireMessage(work, input, id);
          work.chat.insertArtifact(input, { key: input.key, messageId: id, usage: 'referenced' });
          return message;
        }),
    );
  }
}
