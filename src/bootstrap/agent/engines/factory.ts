import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Model } from '../../../agent/contracts.js';
import { createManualEngine } from '../../../agent/engines/manual.js';
import { createLangChainEngine } from '../../../agent/engines/langchain/engine.js';
import { createChatModel } from '../../../infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../../infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../infrastructure/models/model-config.js';
import { loadRuntimeConfig } from './config.js';

export function createConfiguredEngine(
  options: {
    runtimePath?: string;
    configPath?: string;
    mode?: 'real' | 'script';
    scripts?: { manual: () => Model; langchain: () => BaseChatModel };
  } = {},
) {
  const runtime = loadRuntimeConfig(options.runtimePath);
  const config = loadModelConfig(options.configPath);
  const mode = options.mode ?? 'real';
  if (mode !== 'real' && mode !== 'script') {
    throw new Error('Engine mode must be real or script');
  }
  if (mode === 'script' && !options.scripts) {
    throw new Error('Script mode requires explicit model fixtures');
  }
  let engine;
  if (runtime.engine === 'manual') {
    const model = mode === 'script' ? options.scripts!.manual() : createChatModel(config);
    engine = createManualEngine(model);
  } else {
    const model =
      mode === 'script' ? options.scripts!.langchain() : createLangChainChatModel(config);
    engine = createLangChainEngine(model);
  }
  return {
    engine,
    config,
    context: {
      totalTokens: config.contextTokens,
      outputTokens: config.maxOutputTokens,
      protocolTokens: config.protocolTokens ?? 1024,
    },
    label: `${engine.name} / ${mode === 'script' ? 'offline-script' : config.model}`,
  };
}
