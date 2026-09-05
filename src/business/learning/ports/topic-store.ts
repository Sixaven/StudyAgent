import type { Topic } from '../domain/models.js';

export interface TopicStore {
  get(id: string): Topic | null;
  findByNameOrAlias(value: string): readonly Topic[];
  create(topic: Topic): void;
}
