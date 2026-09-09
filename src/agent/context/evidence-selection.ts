import type { JsonValue } from '../../business/shared/contracts.js';
import type { EvidenceSelectionReport, TaskMessage } from '../contracts.js';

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
    const selected: JsonValue[] = [];
    const report: EvidenceSelectionReport = { callId: candidate.callId, selected: [], skipped: [] };
    for (const item of candidate.items) {
      candidate.group[candidate.index] = project(candidate.message, [...selected, item]);
      const id = evidenceId(item) ?? 'unidentified';
      if (cost() <= inputLimit) {
        selected.push(item);
        report.selected.push(id);
      } else {
        // Measure against the empty batch skeleton to distinguish an oversized item
        // from contention with evidence already selected in this or another result.
        const previous = candidates.map((entry) => entry.group[entry.index]!);
        for (const entry of candidates) {
          entry.group[entry.index] = project(entry.message, []);
        }
        candidate.group[candidate.index] = project(candidate.message, [item]);
        const reason = cost() > inputLimit ? 'item_too_large' : 'total_budget';
        for (const [index, entry] of candidates.entries()) {
          entry.group[entry.index] = previous[index]!;
        }
        report.skipped.push({ id, reason });
      }
      candidate.group[candidate.index] = project(candidate.message, selected);
    }
    reports.push(report);
  }
  return reports;
}
