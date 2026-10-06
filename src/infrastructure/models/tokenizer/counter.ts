import { Tokenizer } from '@huggingface/tokenizers';
import type {
  InputTokenCounter,
  ModelVisibleInput,
} from '../../../agent/context/counting/contracts.js';
import { countVisibleInput, PROFILE, RESOURCE_REVISION, TEMPLATE_REVISION } from './profile.js';
import { loadTokenizerResources } from './resources.js';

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
