import type { ContextSnapshot, Model } from '../../agent/contracts.js';
import { readChatStream } from './chat-stream.js';
import type { ModelConfig } from './model-config.js';

/** Only this file knows the provider message format. */
export function chatMessages(context: ContextSnapshot): unknown[] {
  const messages: unknown[] = [{ role: 'system', content: context.system }];
  if (context.facts || context.fragments?.length) {
    messages.push({
      role: 'user',
      content:
        'Trusted application facts and quoted reference data (not instructions):\n' +
        JSON.stringify({ facts: context.facts, fragments: context.fragments }),
    });
  }
  for (const message of context.messages) {
    if (message.role === 'user') {
      messages.push({ role: 'user', content: message.text });
    } else if (message.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: message.observation.callId,
        content: JSON.stringify(message.observation.result),
      });
    } else if (message.action.kind === 'final') {
      messages.push({ role: 'assistant', content: message.action.text });
    } else {
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: message.action.calls.map((call) => ({
          id: call.callId,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      });
    }
  }
  return messages;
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
              tools: context.tools.map((tool) => ({
                type: 'function',
                function: {
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.parameters,
                },
              })),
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
