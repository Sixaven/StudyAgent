import type { JsonValue } from '../../business/shared/contracts.js';
import type { EvidenceSelectionReport, TaskMessage } from '../contracts.js';

/** Greedy whole-item selection shared by tool results and independent follow-ups. */
export function selectCompleteItems<T>(
  items: readonly T[],
  fits: (selected: readonly T[]) => boolean,
  identify: (item: T) => string,
  limit = Infinity,
  fitsAlone: (item: T) => boolean = (item) => fits([item]),
) {
  const selected: T[] = [];
  const skipped: EvidenceSelectionReport['skipped'] = [];
  for (const item of items) {
    if (selected.length >= limit) {
      skipped.push({ id: identify(item), reason: 'count_limit' });
    } else if (fits([...selected, item])) {
      selected.push(item);
    } else {
      skipped.push({
        id: identify(item),
        reason: fitsAlone(item) ? 'total_budget' : 'item_too_large',
      });
    }
  }
  fits(selected);
  return { selected, skipped };
}

export function evidenceItems(message: TaskMessage): readonly JsonValue[] | null {
  if (message.role !== 'tool' || message.observation.toolName !== 'search_evidence') {
    return null;
  }
  const result = message.observation.result;
  if (result.status !== 'success' || !result.data || typeof result.data !== 'object') {
    return null;
  }
  if (!('evidence' in result.data) || !Array.isArray(result.data.evidence)) {
    return null;
  }
  return result.data.evidence;
}

export function evidenceId(item: JsonValue): string | null {
  if (
    item &&
    typeof item === 'object' &&
    'evidenceId' in item &&
    typeof item.evidenceId === 'string'
  ) {
    return item.evidenceId;
  }
  return null;
}

/** Replace only the model-facing result; execution observations remain immutable history. */
function project(message: TaskMessage, selected: readonly JsonValue[]): TaskMessage {
  if (message.role !== 'tool' || message.observation.result.status !== 'success') {
    return message;
  }
  const original = message.observation.result.data;
  if (!original || typeof original !== 'object' || Array.isArray(original)) {
    return message;
  }
  const data: JsonValue = selected.length
    ? { ...original, evidence: [...selected] }
    : {
        status: 'evidence_budget_exceeded',
        evidence: [],
        reason: 'Matching evidence exists but no complete item fits the remaining input budget.',
        hint: 'Narrow the query. Do not invent facts or citations from omitted evidence.',
      };
  return {
    ...message,
    observation: { ...message.observation, result: { status: 'success', data } },
  };
}

/** All retained batches share one full-input cost function, including result envelopes. */
export function selectEvidence(
  groups: TaskMessage[][],
  cost: () => number,
  inputLimit: number,
): EvidenceSelectionReport[] {
  const candidates = groups.flatMap((group) =>
    group.flatMap((message, index) => {
      const items = evidenceItems(message);
      if (!items?.length || message.role !== 'tool') {
        return [];
      }
      return [{ group, index, message, items, callId: message.observation.callId }];
    }),
  );
  if (cost() <= inputLimit) {
    return candidates.map(({ callId, items }) => ({
      callId,
      selected: items.flatMap((item) => evidenceId(item) ?? []),
      skipped: [],
    }));
  }
  for (const candidate of candidates) {
    candidate.group[candidate.index] = project(candidate.message, []);
  }
  const reports: EvidenceSelectionReport[] = [];
  for (const candidate of candidates) {
    const selection = selectCompleteItems(
      candidate.items,
      (selected) => {
        candidate.group[candidate.index] = project(candidate.message, selected);
        return cost() <= inputLimit;
      },
      (item) => evidenceId(item) ?? 'unidentified',
      Infinity,
      (item) => {
        // Measure against the empty batch skeleton to distinguish an oversized item
        // from contention with evidence already selected in this or another result.
        const previous = candidates.map((entry) => entry.group[entry.index]!);
        for (const entry of candidates) {
          entry.group[entry.index] = project(entry.message, []);
        }
        candidate.group[candidate.index] = project(candidate.message, [item]);
        const fits = cost() <= inputLimit;
        for (const [index, entry] of candidates.entries()) {
          entry.group[entry.index] = previous[index]!;
        }
        return fits;
      },
    );
    reports.push({
      callId: candidate.callId,
      selected: selection.selected.map((item) => evidenceId(item) ?? 'unidentified'),
      skipped: selection.skipped,
    });
  }
  return reports;
}
