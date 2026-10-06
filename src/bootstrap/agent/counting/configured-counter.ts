import type { ContextOptions } from '../../../agent/context/budget.js';
import type { ModelConfig } from '../../../infrastructure/models/model-config.js';
import { configuredTokenCounter } from '../../../infrastructure/models/tokenizer/counter.js';

/** All generating production entrypoints share the model adapter's local counter. */
export function configuredContext(config: ModelConfig): ContextOptions {
  const counter = configuredTokenCounter(config);
  if (!counter) {
    throw new Error('Generating configuration requires a tokenizer');
  }
  return {
    totalTokens: config.contextTokens,
    outputTokens: config.maxOutputTokens,
    protocolTokens: config.protocolTokens ?? 1024,
    counter,
  };
}
