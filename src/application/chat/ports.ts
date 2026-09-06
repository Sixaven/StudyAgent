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

export interface TaskStore {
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
}

export interface ChatView {
  chatId: string;
  page: MessagePage;
  activeTask: TaskView | null;
  latestTask: TaskView | null;
}
