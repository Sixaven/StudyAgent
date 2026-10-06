export interface TokenizerIdentity {
  readonly profile: string;
  readonly tokenizerRevision: string;
  readonly templateRevision: string;
}

/** Only the text Chat Completions fields that enter the model prompt. */
export interface ModelVisibleInput {
  readonly messages: readonly unknown[];
  readonly tools: readonly unknown[];
}

export interface InputTokenCounter {
  readonly identity: TokenizerIdentity;
  countText(text: string): number;
  countInput(input: ModelVisibleInput): number;
}
