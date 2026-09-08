import { BusinessError } from '../../shared/contracts.js';
import type { TopicStore } from '../ports/topic-store.js';
import type { Topic } from '../domain/models.js';
import { requireText } from './service-support.js';

export class TopicService {
  constructor(private readonly store: TopicStore) {}

  list(input: { afterId?: string; limit?: number } = {}) {
    const limit = input.limit ?? 20;

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new BusinessError('invalid_input', 'Topic limit must be 1..100');
    }
    if (input.afterId !== undefined) {
      requireText(input.afterId, 'afterId');
    }

    return this.store.list(input.afterId ?? null, limit);
  }

  prepare(input: Topic, update = false) {
    requireText(input.id, 'topicId');
    requireText(input.name, 'name');

    if (!Array.isArray(input.aliases) || typeof update !== 'boolean') {
      throw new BusinessError('invalid_input', 'Invalid topic preparation');
    }
    for (const alias of input.aliases) {
      requireText(alias, 'alias');
    }

    if (input.parentId !== null) {
      requireText(input.parentId, 'parentId');
      if (input.parentId === input.id) {
        throw new BusinessError('invalid_input', 'A topic cannot be its own parent');
      }
    }

    return this.store.prepare(input, update);
  }

  get(id: string): Topic {
    requireText(id, 'topicId');

    const topic = this.store.get(id);

    if (!topic) {
      throw new BusinessError('not_found', 'Topic not found');
    }

    return topic;
  }

  resolve(value: string): Topic {
    requireText(value, 'topic');

    const direct = this.store.get(value);

    if (direct) {
      return direct;
    }

    const matches = this.store.findByNameOrAlias(value);

    if (!matches.length) {
      throw new BusinessError('not_found', 'No matching canonical topic');
    }

    if (matches.length > 1) {
      throw new BusinessError('conflict', 'Topic alias is ambiguous; use a topic ID');
    }

    return matches[0]!;
  }

  create(input: Topic): Topic {
    requireText(input.id, 'topicId');
    requireText(input.name, 'name');

    if (!Array.isArray(input.aliases)) {
      throw new BusinessError('invalid_input', 'Aliases must be an array');
    }

    input.aliases.forEach((alias) => requireText(alias, 'alias'));

    if (input.parentId !== null) {
      if (input.parentId === input.id) {
        throw new BusinessError('invalid_input', 'A topic cannot be its own parent');
      }

      this.get(input.parentId);
    }

    const topic = {
      ...input,
      aliases: [...input.aliases],
    };
    const existing = this.store.get(topic.id);

    if (existing) {
      if (
        existing.name === topic.name &&
        existing.parentId === topic.parentId &&
        [...existing.aliases].sort().join('\0') === [...topic.aliases].sort().join('\0')
      ) {
        return existing;
      }

      throw new BusinessError('conflict', 'Topic ID already exists');
    }

    this.store.create(topic);

    return this.get(topic.id);
  }
}
