import type { ChatTransaction } from './chat-store.js';
import type { LearningTransaction } from './learning-store.js';

export interface LearningWork {
  learning: LearningTransaction;
  chat: ChatTransaction;
}

export interface LearningUnitOfWork {
  run<T>(work: (scope: LearningWork) => T extends PromiseLike<unknown> ? never : T): T;
}
