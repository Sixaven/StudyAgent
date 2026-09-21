import type { JsonValue } from '../../business/shared/contracts.js';
import type { Evidence } from '../../business/knowledge/index.js';
import type { ContextSnapshot, RuntimeTaskState, ContextFragment } from '../contracts.js';
import { canonicalInput, jsonData } from '../tools/learning-inputs.js';

function record(value: unknown): Record<string, JsonValue> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, JsonValue>;
}

export function referenceId(item: Pick<Evidence, 'documentVersionId' | 'chunkId'>): string {
  return item.documentVersionId + ':' + item.chunkId;
}

export function uniqueEvidence(items: readonly Evidence[]): Evidence[] {
  const unique = new Map<string, Evidence>();
  for (const item of items) {
    const id = referenceId(item);
    const previous = unique.get(id);
    if (
      previous &&
      (previous.text !== item.text ||
        canonicalInput(jsonData(previous.location)) !== canonicalInput(jsonData(item.location)))
    ) {
      throw new Error('Conflicting evidence identity');
    }
    if (!previous) {
      unique.set(id, item);
    }
  }
  return [...unique.values()];
}

/** Rebuild optional current references each round; original assessment evidence stays pinned. */
export function learningFragments(state: RuntimeTaskState): ContextFragment[] {
  const fragments = [...(state.input.fragments ?? [])];
  const step = record(record(state.facts?.data)?.currentStep);
  const references = step?.references;
  if (Array.isArray(references)) {
    for (const value of references) {
      const item = record(value);
      if (!item || typeof item.documentVersionId !== 'string' || typeof item.chunkId !== 'string') {
        continue;
      }
      const id = item.documentVersionId + ':' + item.chunkId;
      fragments.push({
        id,
        source: 'evidence',
        required: false,
        data: { ...item, evidenceId: id },
      });
    }
  }
  return fragments;
}

/** Only this detached view is shortened. Business facts and tool observations remain complete. */
export function projectLearningContext(input: ContextSnapshot): ContextSnapshot {
  const context = structuredClone(input);
  const seen = new Map<string, { text: JsonValue | undefined; location: JsonValue | undefined }>();
  function firstEvidence(value: JsonValue): boolean {
    const item = record(value);
    if (!item || typeof item.evidenceId !== 'string') {
      return true;
    }
    const previous = seen.get(item.evidenceId);
    if (previous) {
      if (
        previous.text !== item.text ||
        canonicalInput(previous.location ?? null) !== canonicalInput(item.location ?? null)
      ) {
        throw new Error('Conflicting evidence identity');
      }
      return false;
    }
    seen.set(item.evidenceId, { text: item.text, location: item.location });
    return true;
  }
  // Required copies take precedence so removing an optional duplicate cannot lose the source.
  const fragments = [...(context.fragments ?? [])]
    .sort((a, b) => Number(!!b.required) - Number(!!a.required))
    .filter((fragment) => fragment.source !== 'evidence' || firstEvidence(fragment.data));
  const data = record(context.facts?.data);
  const step = record(data?.currentStep);
  const calls = new Map(
    context.messages.flatMap((message) =>
      message.role === 'assistant' && message.action.kind === 'tools'
        ? message.action.calls.map((call) => [call.callId, call] as const)
        : [],
    ),
  );
  const messages = context.messages.map((message) => {
    if (message.role !== 'tool' || message.observation.result.status !== 'success') {
      return message;
    }
    const result = record(message.observation.result.data);
    if (!result) {
      return message;
    }
    const name = message.observation.toolName;
    if (name === 'search_evidence' && Array.isArray(result.evidence)) {
      result.evidence = result.evidence.map((item) => {
        if (firstEvidence(item)) {
          return item;
        }
        return { evidenceId: record(item)!.evidenceId!, suppliedElsewhere: true };
      });
    } else if (['save_step', 'submit_evaluation', 'complete_session'].includes(name)) {
      const call = calls.get(message.observation.callId);
      const args = record(call?.arguments);
      if (name === 'save_step' && step && result.id === step.id && args?.content === step.content) {
        delete step.content;
        step.contentFromCallId = message.observation.callId;
      }
      const submission = record(step?.submission);
      const evaluation = record(submission?.evaluation);
      if (
        name === 'submit_evaluation' &&
        step &&
        (result.id === step.id || result.stepId === step.id) &&
        evaluation &&
        args?.feedback === evaluation.feedback
      ) {
        delete evaluation.feedback;
        evaluation.feedbackFromCallId = message.observation.callId;
      }
      const receipt: Record<string, JsonValue> = {};
      for (const key of [
        'id',
        'stepId',
        'sessionId',
        'kind',
        'status',
        'sequence',
        'stateVersion',
        'alreadySubmitted',
        'levelBefore',
        'levelAfter',
        'reviewTaskId',
        'reviewDueAt',
        'completedAt',
      ]) {
        if (result[key] !== undefined) {
          receipt[key] = result[key];
        }
      }
      return {
        ...message,
        observation: {
          ...message.observation,
          result: { status: 'success' as const, data: receipt },
        },
      };
    }
    return message;
  });
  if (step && Array.isArray(step.references)) {
    step.referenceIds = step.references.map((value) => {
      const item = record(value)!;
      return String(item.documentVersionId) + ':' + String(item.chunkId);
    });
    step.availableReferenceIds = step.referenceIds.filter(
      (id) => typeof id === 'string' && seen.has(id),
    );
    delete step.references;
  }
  // The initial user message is the authoritative answer for this assessment invocation.
  const submission = record(step?.submission);
  if (
    submission &&
    context.messages.some(
      (message) =>
        message.role === 'user' && message.text === '请评价原始答案：\n' + submission.answer,
    )
  ) {
    delete submission.answer;
    submission.answerFromUserMessage = true;
  }
  if (data) {
    delete data.scope;
    delete data.stateVersion;
    const session = record(data.session);
    if (session) {
      delete session.originalRequest;
    }
  }
  return { ...context, messages, fragments };
}
