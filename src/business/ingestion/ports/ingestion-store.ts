import type {
  Candidate,
  ItemResult,
  RunResult,
  SourceResult,
  SourceState,
} from '../domain/models.js';

export interface IngestionStore {
  startRun(id: string, at: string): void;
  finishRun(result: RunResult): void;
  state(sourceId: string): SourceState;
  saveState(sourceId: string, state: SourceState): void;
  discovered(
    runId: string,
    sourceId: string,
    candidates: readonly Candidate[],
    state: SourceState,
  ): void;
  queue(sourceId: string, key?: string): readonly ItemResult[];
  saveItem(runId: string, sourceId: string, item: ItemResult): void;
  saveSource(runId: string, result: SourceResult): void;
  getRun(runId: string): RunResult | null;
  runItems(runId: string): readonly (ItemResult & {
    readonly sourceId: string;
  })[];
}
