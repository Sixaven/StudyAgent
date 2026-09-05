import type { TopicStore } from '../../../business/learning/ports/topic-store.js';
import type { Topic } from '../../../business/learning/domain/models.js';
import type { SqliteDatabase } from '../connection/database.js';
import { storageError } from './learning-store.js';

export const normalizeTopicName = (value: string): string =>
  value.trim().normalize('NFKC').toLowerCase();

export class SqliteTopicStore implements TopicStore {
  constructor(private readonly database: SqliteDatabase) {}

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
