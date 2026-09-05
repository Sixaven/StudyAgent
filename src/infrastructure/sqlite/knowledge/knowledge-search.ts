import type { SQLInputValue } from 'node:sqlite';
import type {
  CandidateQuery,
  KnowledgeCandidate,
} from '../../../business/knowledge/ports/ports.js';
import type { KnowledgeFilter } from '../../../business/knowledge/domain/results.js';
import type { SourceDocument, KnowledgeChunk } from '../../../business/knowledge/domain/models.js';
import type { SqliteDatabase } from '../connection/database.js';

export function filters(filter: KnowledgeFilter): {
  sql: string;
  params: SQLInputValue[];
} {
  const clauses = ['d.is_current=1'];
  const params: SQLInputValue[] = [];

  if (filter.sourceTypes) {
    clauses.push(`d.source_type IN (${filter.sourceTypes.map(() => '?').join(',')})`);
    params.push(...filter.sourceTypes);
  }

  if (filter.from) {
    clauses.push('d.published_at>=?');
    params.push(filter.from);
  }

  if (filter.to) {
    clauses.push('d.published_at<?');
    params.push(filter.to);
  }

  return {
    sql: clauses.join(' AND '),
    params,
  };
}

export class KnowledgeSearch {
  constructor(private readonly database: SqliteDatabase) {}

  search(input: CandidateQuery): KnowledgeCandidate[] {
    const f = filters(input.filter);
    const match = input.terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ');

    if (input.fieldWeights.some((w) => !Number.isFinite(w) || w < 0)) {
      throw new Error('Invalid search weights');
    }

    const score = match ? `bm25(knowledge_fts, ${input.fieldWeights.join(',')})` : '0.0';
    const params = [...f.params, ...(match ? [match] : [])];
    const candidates = `SELECT d.id, d.logical_key, d.payload AS document, d.fetched_at, c.payload AS chunk, c.sequence,
      d.published_at, d.source_type, ${score} AS score FROM knowledge_fts
      JOIN knowledge_chunks c ON c.id=knowledge_fts.chunk_id JOIN knowledge_documents d ON d.id=c.document_id
      WHERE ${f.sql}${match ? ' AND knowledge_fts MATCH ?' : ''}`;
    const rows =
      input.intent === 'news'
        ? this.database.connection
            .prepare(
              `WITH hits AS MATERIALIZED (${candidates}), ranked AS (
          SELECT *, row_number() OVER (PARTITION BY id ORDER BY score, sequence) AS n FROM hits)
          SELECT * FROM ranked WHERE n=1 AND published_at IS NOT NULL ORDER BY published_at DESC,
          CASE source_type WHEN 'official_release' THEN 0 WHEN 'official_documentation' THEN 1 WHEN 'official_blog' THEN 2 ELSE 3 END, logical_key LIMIT ?`,
            )
            .all(...params, input.limit)
        : this.database.connection
            .prepare(`${candidates} ORDER BY score, d.logical_key, c.sequence LIMIT ?`)
            .all(...params, input.limit);

    return rows.map((r) => ({
      document: {
        ...(JSON.parse(String(r['document'])) as SourceDocument),
        fetchedAt: String(r['fetched_at']) as SourceDocument['fetchedAt'],
      },
      chunk: JSON.parse(String(r['chunk'])) as KnowledgeChunk,
      score: Number(r['score']),
    }));
  }
}
