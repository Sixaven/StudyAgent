import type {
  Chat,
  ChatMessage,
  ChatScope,
  MessagePage,
  MessageLink,
} from '../../business/learning/index.js';
import type {
  ChatExecutionPointer,
  ExternalTask,
  RequestInput,
  RequestRecord,
} from './contracts.js';
import type { MessageInput } from '../../business/learning/services/chat/message-service.js';
import type { ReplyDiscardReason, ReplyPreview } from './streaming/contracts.js';

export interface ChatWriteWork extends ChatReadWork {
  appendUser(input: MessageInput): ChatMessage;
  linkArtifacts(
    input: Parameters<
      import('../../business/learning/services/chat/message-service.js').MessageService['linkArtifacts']
    >[0],
  ): readonly ChatMessage[];
}

export interface ChatWriteUnit extends ChatReadUnit {
  run<T>(work: (access: ChatWriteWork) => T): T;
}

export type ChatObservation =
  | { type: 'task_progress'; taskId: string; phase: import('./contracts.js').ProgressPhase }
  | {
      type: 'reply_preview';
      taskId: string;
      taskRevision: number;
      streamRevision: number;
      preview: ReplyPreview;
    }
  | {
      type: 'reply_discarded';
      taskId: string;
      taskRevision: number;
      streamRevision: number;
      draftId: string;
      reason: ReplyDiscardReason;
    }
  | {
      type: 'message_saved';
      taskId: string;
      message: ChatMessage;
      taskRevision: number;
      streamRevision?: number;
      committedDraftId?: string | null;
    }
  | { type: 'task_finished'; taskId: string; view: TaskView };

export type ChatObserver = (event: ChatObservation) => void;

export interface TaskStore {
  clearUser(userId: string): void;
  getTask(scope: ChatScope, taskId: string): ExternalTask | null;
  getActiveTask(scope: ChatScope): ExternalTask | null;
  getSuccessor(scope: ChatScope, taskId: string): ExternalTask | null;
  insertTask(task: ExternalTask): void;
  updateTask(task: ExternalTask, expectedRevision: number): ExternalTask;
  getRequest(scope: ChatScope, requestId: string): RequestRecord | null;
  recordRequest(input: RequestInput): RequestRecord;
  getPointer(scope: ChatScope): ChatExecutionPointer;
  setPointer(scope: ChatScope, pointer: ChatExecutionPointer): void;
}

/** All methods are bound to the same short database transaction. */
export interface ChatReadWork {
  getOrCreateChat(userId: string): Chat;
  getMessages(scope: ChatScope, beforeSequence: number | undefined, limit: number): MessagePage;
  getArtifacts(
    scope: ChatScope,
    taskId: string,
  ): {
    messages: readonly ChatMessage[];
    links: readonly MessageLink[];
  };
  tasks: TaskStore;
}

export interface ChatReadUnit {
  run<T>(work: (access: ChatReadWork) => T): T;
}

export interface TaskView {
  task: ExternalTask;
  savedMessages: readonly ChatMessage[];
  streamRevision?: number;
  previews?: readonly ReplyPreview[];
}

export interface ChatView {
  chatId: string;
  page: MessagePage;
  activeTask: TaskView | null;
  latestTask: TaskView | null;
}
