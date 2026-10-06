import type {
  DebugModelCallRead,
  DebugBudget,
  DebugEvidenceMetadata,
} from '../../application/debug/contracts/trace.js';
import type { ContextBudgetReport } from '../../agent/contracts.js';
const secretKey =
  /^(authorization|headers|api[_-]?key|client[_-]?secret|password|access[_-]?token|refresh[_-]?token|reasoning[_-]?content|reasoning|chain[_-]?of[_-]?thought)$/i;
export function utf8Preview(value: string, maximum: number): { text: string; truncated: boolean } {
  let bytes = 0;
  let text = '';
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maximum) {
      return { text, truncated: true };
    }
    text += char;
    bytes += size;
  }
  return { text, truncated: false };
}
export function modelPreview(
  source: 'provider_request' | 'script_context',
  input: unknown,
  submitted: boolean,
  maximum: number,
): NonNullable<DebugModelCallRead['preview']> {
  const removed: string[] = [];
  const clean = (value: unknown, path: string, depth = 0): unknown => {
    if (depth > 40) {
      removed.push(path);
      return '[depth limited]';
    }
    if (typeof value === 'string') {
      const safe = value
        .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, 'Bearer [REDACTED]')
        .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
      if (safe !== value) {
        removed.push(path);
      }
      return safe;
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => clean(item, path + '.' + index, depth + 1));
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (secretKey.test(key)) {
          removed.push(path + '.' + key);
          continue;
        }
        result[key] = clean(item, path + '.' + key, depth + 1);
      }
      return result;
    }
    removed.push(path);
    return null;
  };
  const allowed =
    source === 'provider_request'
      ? [
          'model',
          'messages',
          'tools',
          'tool_choice',
          'stream',
          'stream_options',
          'temperature',
          'max_tokens',
          'max_completion_tokens',
          'thinking',
        ]
      : ['system', 'messages', 'tools', 'facts', 'fragments'];
  const projection: Record<string, unknown> = {};
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (allowed.includes(key)) {
        projection[key] = clean(value, key);
      } else {
        removed.push(key);
      }
    }
  }
  const serialized = JSON.stringify(projection);
  const bounded = utf8Preview(serialized, maximum);
  return {
    source,
    submitted,
    redacted: removed.length > 0,
    redactedFields: [...new Set(removed)].slice(0, 100),
    originalBytes: Buffer.byteLength(serialized, 'utf8'),
    ...bounded,
  };
}
export function debugBudget(budget: ContextBudgetReport): DebugBudget {
  return {
    ...budget,
    removed: [...budget.removed],
    retained: [...budget.retained],
    estimatedBeforeTrimming: budget.estimatedBeforeTrimming ?? null,
    estimatedBeforeEvidenceSelection: budget.estimatedBeforeEvidenceSelection ?? null,
    reservedOutput: budget.reservedOutput ?? null,
    reservedProtocol: budget.reservedProtocol ?? null,
    estimateUnit: budget.estimateUnit ?? null,
    estimatorKind: budget.estimatorKind ?? null,
    tokenizer: budget.tokenizer
      ? {
          profile: budget.tokenizer.profile,
          tokenizerRevision: budget.tokenizer.tokenizerRevision,
          templateRevision: budget.tokenizer.templateRevision,
        }
      : null,
    componentsAreAdditive: budget.componentsAreAdditive ?? null,
    componentsAreApproximate: budget.componentsAreApproximate ?? null,
    components: budget.components ? { ...budget.components } : null,
    evidenceSelection: structuredClone([...(budget.evidenceSelection ?? [])]),
  };
}
export function evidenceMetadata(value: unknown): DebugEvidenceMetadata[] {
  const found = new Map<string, DebugEvidenceMetadata>();
  const visit = (item: unknown, depth = 0) => {
    if (depth > 20 || found.size >= 100) {
      return;
    }
    if (Array.isArray(item)) {
      for (const member of item) {
        visit(member, depth + 1);
      }
      return;
    }
    if (!item || typeof item !== 'object') {
      return;
    }
    const object = item as Record<string, unknown>;
    if (
      typeof object.documentVersionId === 'string' &&
      typeof object.chunkId === 'string' &&
      typeof object.title === 'string' &&
      typeof object.originalUrl === 'string'
    ) {
      const { documentVersionId, chunkId, title, originalUrl } = object;
      found.set(documentVersionId + ':' + chunkId, {
        documentVersionId,
        chunkId,
        title,
        originalUrl,
        publishedAt: typeof object.publishedAt === 'string' ? object.publishedAt : null,
      });
    }
    for (const member of Object.values(object)) {
      visit(member, depth + 1);
    }
  };
  visit(value);
  return [...found.values()];
}
