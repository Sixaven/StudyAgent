import type { Topic } from '../domain/models.js';

export interface TopicPage {
  readonly topics: readonly Topic[];
  readonly nextAfterId: string | null;
}

export type TopicPreparation = 'created' | 'unchanged' | 'updated';

export interface TopicStore {
  get(id: string): Topic | null;
  findByNameOrAlias(value: string): readonly Topic[];
  create(topic: Topic): void;
  list(afterId: string | null, limit: number): TopicPage;
  /** Atomically check collisions and prepare metadata, without changing identity or parent. */
  prepare(topic: Topic, update: boolean): TopicPreparation;
}
