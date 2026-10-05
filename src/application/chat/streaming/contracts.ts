export interface ReplyPreview {
  readonly draftId: string;
  readonly order: number;
  readonly text: string;
  readonly revision: number;
}

export interface ReplyPreviewInput {
  readonly sourceId: string;
  readonly order: number;
  readonly text: string;
}

export interface StreamSnapshot {
  readonly streamRevision: number;
  readonly previews: readonly ReplyPreview[];
}

export type ReplyDiscardReason =
  | 'invalid_generation'
  | 'tool_rejected'
  | 'superseded'
  | 'preview_unavailable';

export type ReplyStreamEvent =
  | {
      readonly type: 'reply_preview';
      readonly taskId: string;
      readonly streamRevision: number;
      readonly preview: ReplyPreview;
    }
  | {
      readonly type: 'reply_discarded';
      readonly taskId: string;
      readonly streamRevision: number;
      readonly draftId: string;
      readonly reason: ReplyDiscardReason;
    };
