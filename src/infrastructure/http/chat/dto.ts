import type { ChatMessage, MessagePage } from '../../../business/learning/index.js';
import {
  ChatApiError,
  isActiveStatus,
  type PublicError,
} from '../../../application/chat/contracts.js';
import type { TaskView } from '../../../application/chat/ports.js';

export type ApiResponse<T> = { data: T } | { error: PublicError; requestId?: string };

export function messageDto(message: ChatMessage) {
  return {
    messageId: message.id,
    chatId: message.chatId,
    sequence: message.sequence,
    role: message.role,
    format: message.format,
    content: message.content,
    createdAt: message.createdAt,
    requestId: message.origin.requestId,
    taskId: message.origin.taskId,
    origin: message.origin.kind === 'interaction' ? ('interactive' as const) : message.origin.kind,
    draftId: null,
    // References are immutable message snapshots; their order supplies stable local IDs.
    citations: message.references.map((reference, index) => ({
      ...reference,
      citationId: `c${index + 1}`,
      label: String(index + 1),
    })),
  };
}

export function taskDto(view: TaskView | null) {
  if (!view) {
    return null;
  }
  const task = view.task;
  return {
    chatId: task.chatId,
    taskId: task.taskId,
    requestId: task.requestId,
    userMessageId: task.userMessageId,
    revision: task.revision,
    status: task.status,
    outcome: task.outcome,
    runtimeReason: task.runtimeReason,
    reason: task.reason,
    error: task.error,
    savedMessages: view.savedMessages.map(messageDto),
    streamRevision: view.streamRevision ?? 0,
    previews: isActiveStatus(task.status)
      ? (view.previews ?? []).map((preview) => ({ ...preview }))
      : [],
    canRetry: task.canRetry,
  };
}

export type ChatMessageDto = ReturnType<typeof messageDto>;
export type TaskSnapshot = NonNullable<ReturnType<typeof taskDto>>;

export function pageDto(chatId: string, page: MessagePage) {
  return {
    messages: page.messages.map(messageDto),
    olderCursor:
      page.nextBeforeSequence === null
        ? null
        : Buffer.from(
            JSON.stringify({ version: 1, chatId, beforeSequence: page.nextBeforeSequence }),
          ).toString('base64url'),
  };
}

export function decodeCursor(
  value: string | null,
): { chatId: string; beforeSequence: number } | undefined {
  if (value === null) {
    return undefined;
  }
  try {
    if (value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error('Invalid encoding');
    }
    const bytes = Buffer.from(value, 'base64url');
    const cursor = JSON.parse(bytes.toString('utf8'));
    if (
      bytes.toString('base64url') !== value ||
      cursor.version !== 1 ||
      typeof cursor.chatId !== 'string' ||
      !cursor.chatId.trim() ||
      !Number.isSafeInteger(cursor.beforeSequence) ||
      cursor.beforeSequence <= 0
    ) {
      throw new Error('Invalid cursor');
    }
    return { chatId: cursor.chatId, beforeSequence: cursor.beforeSequence };
  } catch {
    throw new ChatApiError(400, 'invalid_input', '分页游标无效。');
  }
}
