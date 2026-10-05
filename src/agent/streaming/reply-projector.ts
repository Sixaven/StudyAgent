import type { ModelAction, ToolCallDelta } from '../contracts.js';
import {
  observeSafely,
  type ReplyDiscardReason,
  type ReplyObserver,
  type ReplySource,
} from './contracts.js';
import { createToolTextReader, utf8FragmentSize } from './tool-text-reader.js';

type Reader = ReturnType<typeof createToolTextReader>;
type Projection = {
  readonly index: number;
  name: string;
  id: string | null;
  source: ReplySource | null;
  reader: Reader | null;
  pending: string[];
  pendingBytes: number;
  precedingHigh: boolean;
  lastText: string;
  closed: boolean;
};

const defaultLimit = 128 * 1024;
const indexLimit = 1_000_000;

function sourceIdentity(
  externalTaskId: string | undefined,
  runtimeTaskId: string,
  round: number,
  index: number,
  field: ReplySource['field'],
): ReplySource {
  return Object.freeze({
    sourceId: JSON.stringify([externalTaskId ?? null, runtimeTaskId, round, index, field]),
    order: round * indexLimit + index,
    runtimeTaskId,
    round,
    toolIndex: index,
    field,
    callId: null,
  });
}

function targetField(name: string): ReplySource['field'] | null {
  if (name === 'save_step') {
    return 'content';
  }
  if (name === 'submit_evaluation') {
    return 'feedback';
  }
  return null;
}

/** A round owns its readers; completed or discarded sources can never reopen. */
export function createReplyProjector(options: {
  externalTaskId?: string;
  runtimeTaskId: string;
  round: number;
  allowedTools: readonly string[];
  observer: ReplyObserver;
  maxParameterBytes?: number;
  maxTextBytes?: number;
}) {
  const allowed = new Set(options.allowedTools);
  const projections = new Map<number, Projection>();
  const parameterLimit = options.maxParameterBytes ?? defaultLimit;
  let accepting = true;
  let closed = false;

  function discard(projection: Projection, reason: ReplyDiscardReason): void {
    if (projection.closed) {
      return;
    }
    projection.closed = true;
    projection.pending = [];
    projection.reader = null;
    projection.lastText = '';
    if (projection.source) {
      observeSafely(() => options.observer.discard?.(projection.source!, reason));
    }
  }

  function update(projection: Projection): void {
    const state = projection.reader?.snapshot();
    if (!state || !projection.source || projection.closed) {
      return;
    }
    if (state.invalid) {
      discard(projection, state.failureReason ?? 'invalid_generation');
      return;
    }
    if (state.text !== projection.lastText) {
      projection.lastText = state.text;
      observeSafely(() => options.observer.preview?.(projection.source!, state.text));
    }
  }

  function identify(projection: Projection): void {
    const field = targetField(projection.name);
    if (!field || !allowed.has(projection.name)) {
      // A partial function name may be followed by the rest in a later chunk.
      const possible = ['save_step', 'submit_evaluation'].some(
        (name) => allowed.has(name) && name.startsWith(projection.name),
      );
      if (!possible) {
        discard(projection, 'tool_rejected');
      }
      return;
    }
    if (projection.reader) {
      return;
    }
    projection.source = sourceIdentity(
      options.externalTaskId,
      options.runtimeTaskId,
      options.round,
      projection.index,
      field,
    );
    projection.reader = createToolTextReader(field, {
      maxParameterBytes: parameterLimit,
      ...(options.maxTextBytes === undefined ? {} : { maxTextBytes: options.maxTextBytes }),
    });
    for (const part of projection.pending) {
      projection.reader.append(part);
    }
    projection.pending = [];
    update(projection);
  }

  return {
    delta(fragment: ToolCallDelta): void {
      if (
        !accepting ||
        closed ||
        !Number.isSafeInteger(fragment.index) ||
        fragment.index < 0 ||
        fragment.index >= indexLimit
      ) {
        return;
      }
      let projection = projections.get(fragment.index);
      if (!projection) {
        projection = {
          index: fragment.index,
          name: '',
          id: null,
          source: null,
          reader: null,
          pending: [],
          pendingBytes: 0,
          precedingHigh: false,
          lastText: '',
          closed: false,
        };
        projections.set(fragment.index, projection);
      }
      if (projection.closed) {
        return;
      }
      if (fragment.id !== undefined) {
        if (projection.id !== null && projection.id !== fragment.id) {
          discard(projection, 'invalid_generation');
          return;
        }
        projection.id = fragment.id;
      }
      if (fragment.nameDelta !== undefined) {
        const previous = projection.name;
        projection.name += fragment.nameDelta;
        if (projection.source && previous !== projection.name) {
          discard(projection, 'invalid_generation');
          return;
        }
      }
      if (fragment.argumentsDelta !== undefined) {
        const part = fragment.argumentsDelta;
        if (projection.reader) {
          projection.reader.append(part);
        } else {
          projection.pendingBytes += utf8FragmentSize(part, projection.precedingHigh);
          if (part.length) {
            const last = part.charCodeAt(part.length - 1);
            projection.precedingHigh = last >= 0xd800 && last <= 0xdbff;
          }
          if (projection.pendingBytes > parameterLimit) {
            discard(projection, 'preview_unavailable');
            return;
          }
          projection.pending.push(part);
        }
      }
      identify(projection);
      update(projection);
    },
    complete(action: ModelAction): void {
      if (!accepting || closed) {
        return;
      }
      accepting = false;
      for (const projection of projections.values()) {
        if (projection.closed) {
          continue;
        }
        const call = action.kind === 'tools' ? action.calls[projection.index] : undefined;
        const source = projection.source;
        const state = projection.reader?.finish();
        const input = call?.arguments;
        const validInput = input !== null && typeof input === 'object' && !Array.isArray(input);
        const value =
          validInput && source && Object.hasOwn(input, source.field)
            ? (input as Record<string, unknown>)[source.field]
            : undefined;
        if (
          !call ||
          !source ||
          !state ||
          state.invalid ||
          call.name !== projection.name ||
          (projection.id !== null && projection.id !== call.callId) ||
          typeof value !== 'string' ||
          value !== state.text
        ) {
          discard(projection, 'invalid_generation');
          continue;
        }
        projection.source = Object.freeze({ ...source, callId: call.callId });
        observeSafely(() => options.observer.bound?.(projection.source!));
      }
    },
    toolResult(callId: string, success: boolean): void {
      for (const projection of projections.values()) {
        if (projection.closed || projection.source?.callId !== callId) {
          continue;
        }
        if (!success) {
          discard(projection, 'tool_rejected');
        } else {
          // A committed/reused notification is delivered separately by the write adapter.
          projection.closed = true;
          projection.reader = null;
          projection.pending = [];
          projection.lastText = '';
        }
      }
    },
    close(reason: ReplyDiscardReason = 'superseded'): void {
      accepting = false;
      closed = true;
      for (const projection of projections.values()) {
        discard(projection, reason);
      }
    },
  };
}

/** Only follow-up prose uses ordinary text deltas; router/final execution text never does. */
export function createFollowUpProjection(options: {
  externalTaskId?: string;
  runtimeTaskId: string;
  observer: ReplyObserver;
  maxTextBytes?: number;
}) {
  const source = sourceIdentity(options.externalTaskId, options.runtimeTaskId, 1, 0, 'content');
  const limit = options.maxTextBytes ?? defaultLimit;
  let text = '';
  let bytes = 0;
  let pendingHigh = '';
  let accepting = true;
  let closed = false;

  function close(reason: ReplyDiscardReason = 'superseded'): void {
    if (closed) {
      return;
    }
    accepting = false;
    closed = true;
    pendingHigh = '';
    observeSafely(() => options.observer.discard?.(source, reason));
  }

  return {
    source,
    delta(fragment: string): void {
      if (!accepting || closed) {
        return;
      }
      const previous = text;
      for (let index = 0; index < fragment.length; index += 1) {
        const character = fragment[index]!;
        const code = character.charCodeAt(0);
        let decoded = character;
        if (pendingHigh) {
          if (code < 0xdc00 || code > 0xdfff) {
            close('invalid_generation');
            return;
          }
          decoded = pendingHigh + character;
          pendingHigh = '';
        } else if (code >= 0xd800 && code <= 0xdbff) {
          pendingHigh = character;
          continue;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          close('invalid_generation');
          return;
        }
        bytes += Buffer.byteLength(decoded, 'utf8');
        if (bytes > limit) {
          close('preview_unavailable');
          return;
        }
        text += decoded;
      }
      if (text !== previous) {
        observeSafely(() => options.observer.preview?.(source, text));
      }
    },
    complete(fullText: string): boolean {
      if (!accepting || closed) {
        return false;
      }
      accepting = false;
      if (pendingHigh || !text || text !== fullText) {
        close('invalid_generation');
        return false;
      }
      observeSafely(() => options.observer.bound?.(source));
      // The runner now owns the committed-message association and save failure notice.
      closed = true;
      return true;
    },
    close,
  };
}
