import type { TopicStore } from '../../../business/learning/ports/topic-store.js';
import type { Topic } from '../../../business/learning/domain/models.js';
import type { SqliteDatabase } from '../connection/database.js';
import { storageError } from './learning-store.js';
import { BusinessError } from '../../../business/shared/contracts.js';

export const normalizeTopicName = (value: string): string =>
  value.trim().normalize('NFKC').toLowerCase();

export class SqliteTopicStore implements TopicStore {
  constructor(private readonly database: SqliteDatabase) {}

  list(afterId: string | null, limit: number) {
    try {
      const rows = this.database.connection
        .prepare('SELECT id FROM topics WHERE (? IS NULL OR id > ?) ORDER BY id LIMIT ?')
        .all(afterId, afterId, limit + 1);
      const topics = rows.slice(0, limit).map((row) => this.get(String(row['id']))!);
      return {
        topics,
        nextAfterId: rows.length > limit ? topics.at(-1)!.id : null,
      };
    } catch (error) {
      return storageError(error);
    }
  }

  prepare(topic: Topic, update: boolean): 'created' | 'unchanged' | 'updated' {
    try {
      return this.database.transaction(() => {
        const existing = this.get(topic.id);
        if (existing && existing.parentId !== topic.parentId) {
          throw new BusinessError('conflict', 'Topic preparation cannot change parent');
        }
        if (topic.parentId !== null && !this.get(topic.parentId)) {
          throw new BusinessError('not_found', 'Parent topic not found');
        }

        const aliases = topic.aliases.map(normalizeTopicName);
        if (new Set(aliases).size !== aliases.length) {
          throw new BusinessError('invalid_input', 'Duplicate normalized aliases');
        }
        // Check and write under BEGIN IMMEDIATE so another writer cannot introduce ambiguity.
        for (const value of [topic.name, ...topic.aliases]) {
          if (this.findByNameOrAlias(value).some((match) => match.id !== topic.id)) {
            throw new BusinessError('conflict', 'Topic name or alias belongs to another topic');
          }
        }
        const sameAliases =
          existing &&
          JSON.stringify([...existing.aliases].sort()) ===
            JSON.stringify([...topic.aliases].sort());
        if (existing && existing.name === topic.name && sameAliases) {
          return 'unchanged';
        }
        if (existing && !update) {
          throw new BusinessError('conflict', 'Topic metadata differs; explicit update required');
        }

        if (existing) {
          this.database.connection
            .prepare('UPDATE topics SET name=?, normalized_name=? WHERE id=?')
            .run(topic.name, normalizeTopicName(topic.name), topic.id);
          this.database.connection
            .prepare('DELETE FROM topic_aliases WHERE topic_id=?')
            .run(topic.id);
        } else {
          this.database.connection
            .prepare('INSERT INTO topics(id,name,normalized_name,parent_id) VALUES(?,?,?,?)')
            .run(topic.id, topic.name, normalizeTopicName(topic.name), topic.parentId);
        }
        const insert = this.database.connection.prepare(
          'INSERT INTO topic_aliases(topic_id,alias,normalized_alias) VALUES(?,?,?)',
        );
        for (const alias of topic.aliases) {
          insert.run(topic.id, alias, normalizeTopicName(alias));
        }
        return existing ? 'updated' : 'created';
      });
    } catch (error) {
      return storageError(error);
    }
  }

  get(id: string): Topic | null {
    try {
      const row = this.database.connection
        .prepare('SELECT id,name,parent_id FROM topics WHERE id=?')
        .get(id);

      if (!row) {
        return null;
      }

      const aliases = this.database.connection
        .prepare('SELECT alias FROM topic_aliases WHERE topic_id=? ORDER BY normalized_alias')
        .all(id)
        .map((r) => String(r['alias']));

      return {
        id: String(row['id']),
        name: String(row['name']),
        aliases,
        parentId: row['parent_id'] === null ? null : String(row['parent_id']),
      };
    } catch (error) {
      return storageError(error);
    }
  }

  findByNameOrAlias(value: string): readonly Topic[] {
    try {
      const normalized = normalizeTopicName(value);
      const rows = this.database.connection
        .prepare(
          'SELECT id FROM topics WHERE normalized_name=? UNION SELECT topic_id AS id FROM topic_aliases WHERE normalized_alias=? ORDER BY id',
        )
        .all(normalized, normalized);

      return rows.map((r) => this.get(String(r['id']))!);
    } catch (error) {
      return storageError(error);
    }
  }

  create(topic: Topic): void {
    try {
      this.database.transaction(() => {
        this.database.connection
          .prepare('INSERT INTO topics(id,name,normalized_name,parent_id) VALUES(?,?,?,?)')
          .run(topic.id, topic.name, normalizeTopicName(topic.name), topic.parentId);

        const insert = this.database.connection.prepare(
          'INSERT INTO topic_aliases(topic_id,alias,normalized_alias) VALUES(?,?,?)',
        );

        for (const alias of topic.aliases) {
          insert.run(topic.id, alias, normalizeTopicName(alias));
        }
      });
    } catch (error) {
      storageError(error);
    }
  }
}
