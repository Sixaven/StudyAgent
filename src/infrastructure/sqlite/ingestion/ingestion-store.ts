import type { IngestionStore } from '../../../business/ingestion/ports/ingestion-store.js';
import type {
  Candidate,
  ItemResult,
  RunResult,
  SourceResult,
  SourceState,
} from '../../../business/ingestion/domain/models.js';
import type { SqliteDatabase } from '../connection/database.js';

export class SqliteIngestionStore implements IngestionStore {
  constructor(private readonly database: SqliteDatabase) {}

  startRun(id: string, at: string): void {
    this.database.connection
      .prepare('INSERT INTO ingestion_runs(id,started_at) VALUES(?,?)')
      .run(id, at);
  }

  finishRun(r: RunResult): void {
    this.database.connection
      .prepare('UPDATE ingestion_runs SET result_json=? WHERE id=?')
      .run(JSON.stringify(r), r.runId);
  }

  getRun(id: string): RunResult | null {
    const r = this.database.connection
      .prepare('SELECT result_json FROM ingestion_runs WHERE id=?')
      .get(id);

    return r?.['result_json'] ? (JSON.parse(String(r['result_json'])) as RunResult) : null;
  }

  state(id: string): SourceState {
    const r = this.database.connection
      .prepare('SELECT state_json FROM ingestion_sources WHERE source_id=?')
      .get(id);

    return r
      ? (JSON.parse(String(r['state_json'])) as SourceState)
      : {
          cursor: null,
          windowStart: null,
          nextRunAt: null,
        };
  }

  saveState(id: string, s: SourceState): void {
    this.database.connection
      .prepare(
        'INSERT INTO ingestion_sources VALUES(?,?) ON CONFLICT(source_id) DO UPDATE SET state_json=excluded.state_json',
      )
      .run(id, JSON.stringify(s));
  }

  discovered(
    runId: string,
    sourceId: string,
    candidates: readonly Candidate[],
    state: SourceState,
  ): void {
    this.database.transaction(() => {
      for (const candidate of candidates) {
        // Rediscovery deliberately requeues stable pages. Publication compares content
        // hashes, so unchanged documents do not create another knowledge version.
        this.writeItem(runId, sourceId, {
          key: candidate.stableId,
          candidate,
          status: 'pending',
          stage: 'fetch',
          reason: null,
          versionId: null,
          archiveId: null,
          retries: 0,
          durationMs: 0,
        });
      }
      this.saveState(sourceId, state);
    });
  }

  queue(sourceId: string, key?: string): readonly ItemResult[] {
    const rows =
      key === undefined
        ? this.database.connection
            .prepare(
              "SELECT result_json FROM ingestion_items WHERE source_id=? AND status IN ('pending','failed') ORDER BY item_key",
            )
            .all(sourceId)
        : this.database.connection
            .prepare('SELECT result_json FROM ingestion_items WHERE source_id=? AND item_key=?')
            .all(sourceId, key);

    return rows.map((r) => JSON.parse(String(r['result_json'])) as ItemResult);
  }

  saveItem(runId: string, sourceId: string, item: ItemResult): void {
    this.database.transaction(() => this.writeItem(runId, sourceId, item));
  }

  runItems(runId: string): readonly (ItemResult & {
    readonly sourceId: string;
  })[] {
    return this.database.connection
      .prepare(
        'SELECT source_id,result_json FROM ingestion_run_items WHERE run_id=? ORDER BY source_id,item_key',
      )
      .all(runId)
      .map((r) => ({
        ...(JSON.parse(String(r['result_json'])) as ItemResult),
        sourceId: String(r['source_id']),
      }));
  }

  private writeItem(runId: string, sourceId: string, item: ItemResult): void {
    const json = JSON.stringify(item);

    this.database.connection
      .prepare(
        'INSERT INTO ingestion_items VALUES(?,?,?,?) ON CONFLICT(source_id,item_key) DO UPDATE SET status=excluded.status,result_json=excluded.result_json',
      )
      .run(sourceId, item.key, item.status, json);
    this.database.connection
      .prepare(
        'INSERT INTO ingestion_run_items VALUES(?,?,?,?) ON CONFLICT(run_id,source_id,item_key) DO UPDATE SET result_json=excluded.result_json',
      )
      .run(runId, sourceId, item.key, json);
  }

  saveSource(runId: string, result: SourceResult): void {
    this.database.connection
      .prepare(
        'INSERT INTO ingestion_run_sources VALUES(?,?,?) ON CONFLICT(run_id,source_id) DO UPDATE SET result_json=excluded.result_json',
      )
      .run(runId, result.sourceId, JSON.stringify(result));
  }
}
