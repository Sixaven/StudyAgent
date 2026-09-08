import { readFileSync } from 'node:fs';
import type { Topic } from '../../business/learning/domain/models.js';
import type { TopicService } from '../../business/learning/services/topic-service.js';

/** Validate the entire file before any writes; prepare commits one topic at a time. */
export function parseTopicCatalog(value: unknown): readonly Topic[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('Expected at most 100 configured topics');
  }

  const ids = new Set<string>();
  const names = new Map<string, string>();
  const topics: Topic[] = [];

  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      Object.keys(item).some((key) => !['id', 'name', 'aliases', 'parentId'].includes(key))
    ) {
      throw new Error('Invalid topic entry');
    }

    for (const field of ['id', 'name']) {
      if (typeof item[field] !== 'string' || !item[field].trim() || item[field].length > 200) {
        throw new Error('Invalid topic identity or name');
      }
    }

    if (
      ids.has(item.id) ||
      !Array.isArray(item.aliases) ||
      item.aliases.length > 20 ||
      item.aliases.some(
        (alias: unknown) => typeof alias !== 'string' || !alias.trim() || alias.length > 200,
      ) ||
      (item.parentId !== null && (typeof item.parentId !== 'string' || !item.parentId.trim()))
    ) {
      throw new Error('Invalid topic aliases, parent or duplicate ID');
    }

    ids.add(item.id);
    const aliasKeys = item.aliases.map((alias: string) =>
      alias.trim().normalize('NFKC').toLowerCase(),
    );
    if (new Set(aliasKeys).size !== aliasKeys.length) {
      throw new Error('Duplicate normalized aliases');
    }

    for (const text of [item.name, ...item.aliases]) {
      const key = text.trim().normalize('NFKC').toLowerCase();
      if (names.has(key) && names.get(key) !== item.id) {
        throw new Error('Ambiguous configured topic name or alias');
      }
      names.set(key, item.id);
    }

    topics.push({
      id: item.id,
      name: item.name,
      aliases: [...item.aliases],
      parentId: item.parentId,
    });
  }

  const ordered: Topic[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(topics.map((topic) => [topic.id, topic]));

  function visit(topic: Topic): void {
    if (visiting.has(topic.id)) {
      throw new Error('Cyclic topic parents');
    }
    if (visited.has(topic.id)) {
      return;
    }

    visiting.add(topic.id);
    const parent = topic.parentId === null ? undefined : byId.get(topic.parentId);
    if (parent) {
      visit(parent);
    }
    visiting.delete(topic.id);
    visited.add(topic.id);
    ordered.push(topic);
  }

  for (const topic of topics) {
    visit(topic);
  }

  return ordered;
}

export function loadTopicCatalog(path = 'config/learning/topics.json') {
  return parseTopicCatalog(JSON.parse(readFileSync(path, 'utf8')));
}

export function prepareTopicCatalog(
  service: TopicService,
  topics: readonly Topic[],
  update = false,
) {
  return parseTopicCatalog(topics).map((topic) => ({
    id: topic.id,
    status: service.prepare(topic, update),
  }));
}
