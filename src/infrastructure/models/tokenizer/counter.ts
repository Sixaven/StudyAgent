import { Tokenizer } from '@huggingface/tokenizers';
import { resolve } from 'node:path';
import type { ModelConfig } from '../model-config.js';
import type {
  InputTokenCounter,
  ModelVisibleInput,
} from '../../../agent/context/counting/contracts.js';
import { countVisibleInput, PROFILE, RESOURCE_REVISION, TEMPLATE_REVISION } from './profile.js';
import { loadTokenizerResources } from './resources.js';

const counters = new Map<string, InputTokenCounter>();

/** Bounded resource-instance cache; never stores full requests or raw user text. */
export function configuredTokenCounter(config: ModelConfig): InputTokenCounter | undefined {
  if (!config.tokenizer) {
    return undefined; // Explicit low-level injected configs, not loadModelConfig production configs.
  }
  if (config.tokenizer.profile !== PROFILE) {
    throw new Error('Unsupported tokenizer profile');
  }
  const directory = resolve(config.tokenizer.directory);
  const key = JSON.stringify([directory, config.model, config.tokenizer.profile]);
  const existing = counters.get(key);
  if (existing) {
    return existing;
  }
  const counter = createTokenCounter(directory, config.model);
  if (counters.size >= 4) {
    counters.delete(counters.keys().next().value!);
  }
  counters.set(key, counter);
  return counter;
}

export function createTokenCounter(
  directory: string,
  model: string,
): InputTokenCounter & {
  encodeText(text: string): number[];
} {
  const resources = loadTokenizerResources(directory, model);
  const tokenizer = new Tokenizer(resources.tokenizer, resources.config);
  const encodeText = (text: string) => tokenizer.encode(text, { add_special_tokens: false }).ids;
  const countText = (text: string) => encodeText(text).length;
  return Object.freeze({
    identity: Object.freeze({
      profile: PROFILE,
      tokenizerRevision: RESOURCE_REVISION,
      templateRevision: TEMPLATE_REVISION,
    }),
    encodeText,
    countText,
    countInput: (input: ModelVisibleInput) => countVisibleInput(input, countText),
  });
}
