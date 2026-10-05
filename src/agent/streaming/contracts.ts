/** Internal generation identities never become model arguments or business fingerprints. */
export interface ReplySource {
  readonly sourceId: string;
  readonly order: number;
  readonly runtimeTaskId: string;
  readonly round: number;
  readonly toolIndex: number;
  readonly field: 'content' | 'feedback';
  readonly callId: string | null;
}

export type ReplyDiscardReason =
  | 'invalid_generation'
  | 'tool_rejected'
  | 'superseded'
  | 'preview_unavailable';

export interface ReplyObserver {
  preview?(source: ReplySource, text: string): void;
  /** Called only after the complete model result agrees with the extracted body. */
  bound?(source: ReplySource): void;
  discard?(source: ReplySource, reason: ReplyDiscardReason): void;
}

export interface ReplyStreamingOptions {
  readonly externalTaskId?: string;
  readonly observer: ReplyObserver;
}

export interface LearningWriteAssociation {
  readonly runtimeTaskId?: string;
  readonly round: number;
  readonly toolIndex?: number;
  readonly callId: string;
  readonly operationId: string | null;
  readonly sessionId: string;
  readonly stepId?: string;
  readonly kind: 'step' | 'evaluation';
  readonly reused: boolean;
}

export interface LearningWriteObserver {
  beforeWrite?(association: LearningWriteAssociation): void;
  saved?(association: LearningWriteAssociation & { readonly stepId: string }): void;
}

/** Observing a generation or committed write must never change its execution outcome. */
export function observeSafely(callback: () => unknown): void {
  try {
    const result = callback();
    if (result instanceof Promise) {
      void result.catch(() => {});
    }
  } catch {
    // A failed preview is disposable; the original model/tool path remains authoritative.
  }
}
