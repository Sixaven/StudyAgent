import { normalizeDocument } from '../../knowledge/processing/normalization.js';
import { chunkDocument } from '../../knowledge/processing/chunking.js';
import type { KnowledgePublishPort } from '../../knowledge/ports/ports.js';
import type { RawArchive } from '../ports/raw-archive.js';
import type { ContentParser, SourceAdapter } from '../ports/source-adapter.js';
import {
  IngestionError,
  safeReason,
  type SourceConfig,
  type ItemResult,
  type Stage,
} from '../domain/models.js';
import { candidateReason, checkBody } from '../policies/quality-policy.js';
import { withRetry, type Sleeper } from '../policies/retry-policy.js';

export class IngestionPipeline {
  constructor(
    private readonly archive: RawArchive,
    private readonly parser: ContentParser,
    private readonly publish: KnowledgePublishPort,
    private readonly sleeper?: Sleeper,
  ) {}

  async process(
    source: SourceConfig,
    original: ItemResult,
    adapter: SourceAdapter,
    progress: (item: ItemResult) => void,
    signal?: AbortSignal,
  ): Promise<{
    item: ItemResult;
    deferMs: number | null;
  }> {
    const start = Date.now();
    let item: ItemResult = {
      ...original,
      status: 'pending',
      reason: null,
      retries: 0,
    };
    const stage = (value: Stage) => {
      item = {
        ...item,
        stage: value,
      };
      progress(item);
    };

    try {
      const reason = candidateReason(source, item.candidate);

      if (reason) {
        return {
          item: {
            ...item,
            status: 'skipped',
            stage: 'quality',
            reason,
            durationMs: Date.now() - start,
          },
          deferMs: null,
        };
      }

      stage('fetch');

      const raw = await withRetry(
        () => adapter.fetch(source, item.candidate, signal),
        () => {
          item = {
            ...item,
            retries: item.retries + 1,
          };
        },
        signal,
        this.sleeper,
      );

      if (signal?.aborted) {
        throw new IngestionError('cancelled');
      }

      stage('archive');
      item = {
        ...item,
        archiveId: this.archive.put(raw),
      };
      stage('parse');

      const body = this.parser.parse(raw);

      stage('quality');
      checkBody(body);

      const document = normalizeDocument({
        sourceId: source.id,
        stableId: item.candidate.stableId,
        url: item.candidate.url,
        title: item.candidate.title,
        sourceType: source.sourceType,
        publisher: source.publisher,
        body,
        fetchedAt: raw.metadata.fetchedAt,
        publishedAt: item.candidate.publishedAt,
        rawArchiveId: item.archiveId,
        tags: source.tags,
      });
      const anchors = this.parser.anchors?.(raw);
      const chunks = chunkDocument(document).map((chunk) => {
        const anchor = anchors?.get(chunk.location.sectionPath.at(-1) ?? '');

        return anchor
          ? {
              ...chunk,
              location: {
                ...chunk.location,
                anchor,
              },
            }
          : chunk;
      });

      stage('publish');

      const result = this.publish.publish({
        document,
        chunks,
      });

      if (result.status === 'unavailable' || result.status === 'invalid_input') {
        throw new IngestionError(result.reason);
      }

      item = {
        ...item,
        status: result.status === 'published' ? 'published' : 'skipped',
        reason: result.status === 'unchanged' ? 'unchanged' : null,
        versionId: result.documentVersionId,
      };

      return {
        item: {
          ...item,
          durationMs: Date.now() - start,
        },
        deferMs: null,
      };
    } catch (error) {
      return {
        item: {
          ...item,
          status: safeReason(error) === 'too_short' ? 'skipped' : 'failed',
          reason: safeReason(error),
          durationMs: Date.now() - start,
        },
        deferMs: error instanceof IngestionError ? error.retryAfterMs : null,
      };
    }
  }
}
