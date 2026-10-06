import { emitModelInput } from '../../../agent/context/diagnostics.js';
import { ChatOpenAI } from '@langchain/openai';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import type { ChatGenerationChunk } from '@langchain/core/outputs';
import type { Model, ToolCallDelta } from '../../../agent/contracts.js';
import { ModelProtocolError } from '../../../agent/contracts.js';
import { observeSafely } from '../../../agent/streaming/contracts.js';
import type { ModelConfig } from '../model-config.js';
import { langchainMessages, modelAction } from './messages.js';
import {
  modelCallScope,
  withModelCall,
  modelContextOverflow,
} from '../../../agent/context/diagnostics.js';
import { checkRequest, rejectResponse, reportUsage } from '../request-context.js';
import { configuredTokenCounter } from '../tokenizer/counter.js';

type PartialToolCall = { id: string; name: string; arguments: string };

/** SDK previews may repair JSON or replace names; only original complete fragments authorize tools. */
class CompleteToolCalls {
  private readonly calls = new Map<number, PartialToolCall>();

  read(message: AIMessageChunk): void {
    for (const fragment of message.tool_call_chunks ?? []) {
      const index = fragment.index;
      if (!Number.isSafeInteger(index) || index === undefined || index < 0 || index > 127) {
        throw new ModelProtocolError('Invalid tool index');
      }
      const values = [fragment.id, fragment.name, fragment.args];
      if (
        values.some((value) => value !== undefined && value !== null && typeof value !== 'string')
      ) {
        throw new ModelProtocolError('Invalid tool fragment');
      }
      const call = this.calls.get(index) ?? { id: '', name: '', arguments: '' };
      if (fragment.id !== undefined && fragment.id !== null) {
        if (call.id && call.id !== fragment.id) {
          throw new ModelProtocolError('Invalid tool identity');
        }
        call.id = fragment.id;
      }
      call.name += fragment.name ?? '';
      call.arguments += fragment.args ?? '';
      this.calls.set(index, call);
    }
  }

  complete(message: AIMessageChunk): void {
    if (this.calls.size === 0) {
      return;
    }
    if (message.response_metadata.finish_reason !== 'tool_calls') {
      throw new ModelProtocolError('Inconsistent tool completion');
    }
    const ids = new Set<string>();
    const calls = [...this.calls.entries()].sort(([left], [right]) => left - right);
    const normalized = calls.map(([index, call], position) => {
      if (index !== position || !call.id.trim() || !call.name.trim() || ids.has(call.id)) {
        throw new ModelProtocolError('Incomplete tool identity');
      }
      ids.add(call.id);
      let argumentsValue: unknown;
      try {
        argumentsValue = JSON.parse(call.arguments);
      } catch {
        throw new ModelProtocolError('Incomplete tool arguments');
      }
      if (
        argumentsValue === null ||
        typeof argumentsValue !== 'object' ||
        Array.isArray(argumentsValue)
      ) {
        throw new ModelProtocolError('Invalid tool arguments');
      }
      return {
        id: call.id,
        name: call.name,
        args: argumentsValue as Record<string, unknown>,
        type: 'tool_call' as const,
      };
    });
    // Replace the SDK's partial-JSON interpretation only after strict parsing succeeds.
    message.tool_calls = normalized;
    message.invalid_tool_calls = [];
    message.tool_call_chunks = calls.map(([index, call]) => ({
      index,
      id: call.id,
      name: call.name,
      args: call.arguments,
      type: 'tool_call_chunk',
    }));
  }
}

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
    const completeTools = new CompleteToolCalls();
    for await (const chunk of this._streamResponseChunks(...args)) {
      chunk.message.response_metadata = {
        ...chunk.generationInfo,
        ...chunk.message.response_metadata,
      };
      if (!AIMessageChunk.isInstance(chunk.message)) {
        throw new ModelProtocolError('Unexpected model message');
      }
      completeTools.read(chunk.message);
      aggregate = aggregate ? aggregate.concat(chunk) : chunk;
    }
    if (!aggregate) {
      throw new ModelProtocolError('Empty model stream');
    }
    if (!AIMessageChunk.isInstance(aggregate.message)) {
      throw new ModelProtocolError('Unexpected model message');
    }
    completeTools.complete(aggregate.message);
    modelAction(aggregate.message);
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
  configuredTokenCounter(config);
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
        emitModelInput('provider_request', JSON.parse(init.body), false);
        const budget = checkRequest(config, JSON.parse(init.body));
        emitModelInput('provider_request', JSON.parse(init.body), true);
        const response = await (options.fetch ?? fetch)(target, init);
        if (!response.ok) {
          return rejectResponse(response, budget);
        }
        return response;
      },
    },
  });
}

/** Unidentifiable preview fragments are disposable; final model validation stays authoritative. */
export function toolCallDeltas(chunk: unknown): readonly ToolCallDelta[] {
  if (chunk === null || typeof chunk !== 'object' || !('tool_call_chunks' in chunk)) {
    return [];
  }
  if (!Array.isArray(chunk.tool_call_chunks)) {
    return [];
  }
  const deltas: ToolCallDelta[] = [];
  for (const call of chunk.tool_call_chunks) {
    if (
      call === null ||
      typeof call !== 'object' ||
      !Number.isSafeInteger(call.index) ||
      call.index < 0 ||
      call.index > 127
    ) {
      continue;
    }
    const fields = [call.id, call.name, call.args];
    if (
      fields.some((value) => value !== undefined && value !== null && typeof value !== 'string')
    ) {
      continue;
    }
    deltas.push({
      index: call.index,
      ...(typeof call.id === 'string' ? { id: call.id } : {}),
      ...(typeof call.name === 'string' ? { nameDelta: call.name } : {}),
      ...(typeof call.args === 'string' ? { argumentsDelta: call.args } : {}),
    });
  }
  return deltas;
}

export function asProjectModel(model: BaseChatModel): Model {
  return async (context, signal, onDelta, onToolCallDelta) => {
    signal.throwIfAborted();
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
    const completeTools = new CompleteToolCalls();
    for await (const chunk of await bound.stream(langchainMessages(context), { signal })) {
      signal.throwIfAborted();
      completeTools.read(chunk);
      aggregate = aggregate ? aggregate.concat(chunk) : chunk;
      if (chunk.text) {
        observeSafely(() => onDelta?.(chunk.text));
      }
      for (const delta of toolCallDeltas(chunk)) {
        if (!signal.aborted) {
          observeSafely(() => onToolCallDelta?.(delta));
        }
      }
    }
    signal.throwIfAborted();
    if (!aggregate) {
      throw new ModelProtocolError('Empty model stream');
    }
    completeTools.complete(aggregate);
    return modelAction(aggregate);
  };
}
