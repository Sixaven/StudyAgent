import { emitModelInput } from '../../agent/context/diagnostics.js';
import type { ContextSnapshot, Model } from '../../agent/contracts.js';
import { readChatStream } from './chat-stream.js';
import type { ModelConfig } from './model-config.js';
import { checkRequest, rejectResponse, reportUsage } from './request-context.js';
import { configuredTokenCounter } from './tokenizer/counter.js';

import { modelMessages, modelTools } from '../../agent/context/budget.js';
export function chatMessages(context: ContextSnapshot): unknown[] {
  return modelMessages(context);
}

export function createChatModel(
  config: ModelConfig,
  options: { environment?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {},
): Model {
  configuredTokenCounter(config);
  const key = (options.environment ?? process.env)[config.apiKeyEnv];
  if (!key?.trim()) {
    throw new Error('Missing model credential: set ' + config.apiKeyEnv);
  }
  const request = options.fetch ?? fetch;
  return async (context, signal, onDelta, onToolCallDelta) => {
    const combined = AbortSignal.any([signal, AbortSignal.timeout(config.modelTimeoutMs)]);
    const body = JSON.stringify({
      model: config.model,
      messages: chatMessages(context),
      stream: true,
      stream_options: { include_usage: true },
      temperature: config.temperature,
      max_tokens: config.maxOutputTokens,
      ...(config.thinking === null ? {} : { thinking: { type: config.thinking } }),
      ...(context.tools.length
        ? {
            tools: modelTools(context),
            tool_choice: 'auto',
          }
        : {}),
    });
    emitModelInput('provider_request', JSON.parse(body), false);
    const budget = checkRequest(config, JSON.parse(body));
    combined.throwIfAborted();
    emitModelInput('provider_request', JSON.parse(body), true);
    const response = await request(config.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      signal: combined,
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body,
    });
    if (!response.ok) {
      return rejectResponse(response, budget);
    }
    let usage: unknown = null;
    try {
      return await readChatStream(
        response,
        combined,
        onDelta,
        (value) => {
          usage = value;
        },
        onToolCallDelta,
      );
    } finally {
      reportUsage(usage, budget);
    }
  };
}
