import { BusinessError } from '../../shared/contracts.js';
import type { TopicStore } from '../ports/topic-store.js';
import type { Topic } from '../domain/models.js';
import { requireText } from './service-support.js';

export class TopicService {
  constructor(private readonly store: TopicStore) {}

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
