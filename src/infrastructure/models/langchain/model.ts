import { ChatOpenAI } from '@langchain/openai';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import type { ChatGenerationChunk } from '@langchain/core/outputs';
import type { Model } from '../../../agent/contracts.js';
import { ModelProtocolError } from '../../../agent/contracts.js';
import type { ModelConfig } from '../model-config.js';
import { langchainMessages, modelAction } from './messages.js';
import {
  modelCallScope,
  withModelCall,
  modelContextOverflow,
} from '../../../agent/context/diagnostics.js';
import { checkRequest, rejectResponse, reportUsage } from '../request-context.js';

// Chat Completions streams can close cleanly at HTTP level before the model has
// finished. Require its finish marker before allowing createAgent to run tools.
class CompleteChatModel extends ChatOpenAI {
  withConfig(config: Parameters<ChatOpenAI['withConfig']>[0]) {
    const model = new CompleteChatModel(this.fields);
    model.defaultOptions = { ...this.defaultOptions, ...config };
    return model;
  }

  async _generate(...args: Parameters<ChatOpenAI['_generate']>) {
    // The upstream streaming invoke estimates tokens after receiving the response,
    // which downloads a tokenizer. Our context builder already owns budgeting.
    let aggregate: ChatGenerationChunk | undefined;
    for await (const chunk of this._streamResponseChunks(...args)) {
      chunk.message.response_metadata = {
        ...chunk.generationInfo,
        ...chunk.message.response_metadata,
      };
      aggregate = aggregate ? aggregate.concat(chunk) : chunk;
    }
    if (!aggregate) {
      throw new ModelProtocolError('Empty model stream');
    }
    return { generations: [aggregate] };
  }

  async *_streamResponseChunks(...args: Parameters<ChatOpenAI['_streamResponseChunks']>) {
    let finished = false;
    let usage: unknown = null;
    const scope = { ...modelCallScope.getStore() };
    const iterator = super._streamResponseChunks(...args);
    try {
      while (true) {
        const next = await withModelCall(scope, () => iterator.next());
        if (next.done) {
          break;
        }
        const chunk = next.value;
        if (AIMessageChunk.isInstance(chunk.message) && chunk.message.usage_metadata) {
          usage = chunk.message.usage_metadata;
        }
        const reason =
          chunk.generationInfo?.finish_reason ?? chunk.message.response_metadata.finish_reason;
        if (reason) {
          finished = true;
        }
        yield chunk;
      }
      if (!finished) {
        throw new ModelProtocolError('Model stream ended without finish reason');
      }
    } catch (error) {
      throw modelContextOverflow(error) ?? error;
    } finally {
      await iterator.return?.(undefined);
      if (finished && scope.requestBudget) {
        withModelCall(scope, () => reportUsage(usage, scope.requestBudget!));
      }
    }
  }
}

export function createLangChainChatModel(
  config: ModelConfig,
  options: { environment?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {},
): ChatOpenAI {
  const key = (options.environment ?? process.env)[config.apiKeyEnv];
  if (!key?.trim()) {
    throw new Error('Missing model credential: set ' + config.apiKeyEnv);
  }
  return new CompleteChatModel({
    apiKey: key,
    model: config.model,
    temperature: config.temperature,
    maxTokens: config.maxOutputTokens,
    timeout: config.modelTimeoutMs,
    maxRetries: 0,
    streaming: true,
    streamUsage: true,
    useResponsesApi: false,
    modelKwargs: config.thinking === null ? {} : { thinking: { type: config.thinking } },
    configuration: {
      baseURL: config.baseUrl,
      fetch: async (target, init) => {
        if (typeof init?.body !== 'string') {
          throw new Error('Expected serialized model request');
        }
        const budget = checkRequest(config, JSON.parse(init.body));
        const response = await (options.fetch ?? fetch)(target, init);
        if (!response.ok) {
          return rejectResponse(response, budget);
        }
        return response;
      },
    },
  });
}

export function asProjectModel(model: BaseChatModel): Model {
  return async (context, signal, onDelta) => {
    const bound = context.tools.length
      ? model.bindTools!(
          context.tools.map((description) => ({
            type: 'function',
            function: {
              name: description.name,
              description: description.description,
              parameters: description.parameters,
            },
          })),
        )
      : model;
    let aggregate: AIMessageChunk | undefined;
    for await (const chunk of await bound.stream(langchainMessages(context), { signal })) {
      signal.throwIfAborted();
      aggregate = aggregate ? aggregate.concat(chunk) : chunk;
      if (chunk.text) {
        onDelta?.(chunk.text);
      }
    }
    if (!aggregate) {
      throw new ModelProtocolError('Empty model stream');
    }
    return modelAction(aggregate);
  };
}
