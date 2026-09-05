import type {
  KnowledgePublication,
  KnowledgeReadStore,
  KnowledgePublishStore,
  CandidateQuery,
  PublicationResult,
} from '../../../business/knowledge/ports/ports.js';
import type { KnowledgeFilter } from '../../../business/knowledge/domain/results.js';
import type { SourceDocument, KnowledgeChunk } from '../../../business/knowledge/domain/models.js';
import type { UtcTimestamp } from '../../../business/shared/contracts.js';
import type { SqliteDatabase } from '../connection/database.js';
import { KnowledgeSearch, filters } from './knowledge-search.js';
import { KnowledgeStorageError } from '../../../business/knowledge/ports/ports.js';

export class SqliteKnowledgeStore implements KnowledgeReadStore, KnowledgePublishStore {
  private readonly searcher: KnowledgeSearch;

  constructor(private readonly database: SqliteDatabase) {
    this.searcher = new KnowledgeSearch(database);
  }

  getVersion(id: string): SourceDocument | null {
    const row = this.database.connection
      .prepare('SELECT payload, fetched_at FROM knowledge_documents WHERE id=?')
      .get(id);

    return row
      ? {
          ...(JSON.parse(String(row['payload'])) as SourceDocument),
          fetchedAt: String(row['fetched_at']) as UtcTimestamp,
        }
      : null;
  }

  getCurrentVersion(key: string): SourceDocument | null {
    const row = this.database.connection
      .prepare('SELECT id FROM knowledge_documents WHERE logical_key=? AND is_current=1')
      .get(key);

    return row ? this.getVersion(String(row['id'])) : null;
  }

  getChunks(versionId: string): KnowledgeChunk[] {
    return this.database.connection
      .prepare('SELECT payload FROM knowledge_chunks WHERE document_id=? ORDER BY sequence')
      .all(versionId)
      .map((r) => JSON.parse(String(r['payload'])) as KnowledgeChunk);
  }

  countCurrentDocuments(filter: KnowledgeFilter = {}): number {
    const f = filters(filter);

    return Number(
      this.database.connection
        .prepare(`SELECT count(*) AS n FROM knowledge_documents d WHERE ${f.sql}`)
        .get(...f.params)?.['n'],
    );
  }

  search(input: CandidateQuery) {
    try {
      return this.searcher.search(input);
    } catch {
      throw new KnowledgeStorageError('index_unavailable');
    }
  }

  touchFetchedAt(id: string, at: UtcTimestamp): void {
    this.database.connection
      .prepare('UPDATE knowledge_documents SET fetched_at=max(fetched_at,?) WHERE id=?')
      .run(at, id);
  }

  publishAtomically(input: KnowledgePublication): PublicationResult {
    return this.database.transaction(() => {
      const db = this.database.connection;
      const document = input.document;
      const current = this.getCurrentVersion(document.logicalKey);
      const existing = db
        .prepare('SELECT id FROM knowledge_documents WHERE logical_key=? AND content_hash=?')
        .get(document.logicalKey, document.contentHash);
      const id = existing ? String(existing['id']) : document.id;

      if (existing) {
        this.touchFetchedAt(id, document.fetchedAt);
      } else {
        const stored: SourceDocument = {
          ...document,
          previousVersionId: current?.id ?? null,
        };

        db.prepare(
          'INSERT INTO knowledge_documents(id,logical_key,content_hash,fetched_at,published_at,source_type,previous_id,payload) VALUES(?,?,?,?,?,?,?,?)',
        ).run(
          id,
          document.logicalKey,
          document.contentHash,
          document.fetchedAt,
          document.publishedAt,
          document.sourceType,
          stored.previousVersionId,
          JSON.stringify(stored),
        );

        const insert = db.prepare(
          'INSERT INTO knowledge_chunks(id,document_id,sequence,payload) VALUES(?,?,?,?)',
        );

        for (const chunk of input.chunks) {
          insert.run(chunk.id, id, chunk.sequence, JSON.stringify(chunk));
        }
      }

      if (current?.id !== id) {
        if (current) {
          db.prepare('DELETE FROM knowledge_fts WHERE document_id=?').run(current.id);
        }

        db.prepare('UPDATE knowledge_documents SET is_current=0 WHERE logical_key=?').run(
          document.logicalKey,
        );

        const stored = this.getVersion(id)!;
        const index = db.prepare(
          'INSERT INTO knowledge_fts(title,section,body,chunk_id,document_id) VALUES(?,?,?,?,?)',
        );

        for (const chunk of this.getChunks(id)) {
          index.run(stored.title, chunk.location.sectionPath.join(' / '), chunk.text, chunk.id, id);
        }
        db.prepare('UPDATE knowledge_documents SET is_current=1 WHERE id=?').run(id);
      }

      return {
        status: existing ? 'unchanged' : 'published',
        documentVersionId: id,
      };
    });
  }
}
