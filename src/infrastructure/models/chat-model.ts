import type { ContextSnapshot, Model } from '../../agent/contracts.js';
import { readChatStream } from './chat-stream.js';
import type { ModelConfig } from './model-config.js';

import { modelMessages, modelTools } from '../../agent/context/budget.js';
export function chatMessages(context: ContextSnapshot): unknown[] {
  return modelMessages(context);
}

export function createChatModel(
  config: ModelConfig,
  options: { environment?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {},
): Model {
  const key = (options.environment ?? process.env)[config.apiKeyEnv];
  if (!key?.trim()) {
    throw new Error('Missing model credential: set ' + config.apiKeyEnv);
  }
  const request = options.fetch ?? fetch;
  return async (context, signal, onDelta) => {
    const combined = AbortSignal.any([signal, AbortSignal.timeout(config.modelTimeoutMs)]);
    const response = await request(config.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      signal: combined,
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: config.model,
        messages: chatMessages(context),
        stream: true,
        temperature: config.temperature,
        max_tokens: config.maxOutputTokens,
        ...(config.thinking === null ? {} : { thinking: { type: config.thinking } }),
        ...(context.tools.length
          ? {
              tools: modelTools(context),
              tool_choice: 'auto',
            }
          : {}),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Model HTTP request failed (' + response.status + ')');
    }
    return readChatStream(response, combined, onDelta);
  };
}
