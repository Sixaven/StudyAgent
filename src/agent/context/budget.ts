import type { ContextBudgetReport, ContextSnapshot } from '../contracts.js';
import type { InputTokenCounter } from './counting/contracts.js';

export type TokenEstimator = (value: unknown) => number;
export interface ContextOptions {
  system?: string;
  totalTokens?: number;
  outputTokens?: number;
  protocolTokens?: number;
  estimate?: TokenEstimator;
  counter?: InputTokenCounter;
}
export type BudgetInput = ContextOptions | number;
export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[];
}
export const estimateTokens: TokenEstimator = (value) =>
  Buffer.byteLength(JSON.stringify(value), 'utf8');

/** The shared model-visible representation, without runtime observations or diagnostics. */
export function modelMessages(context: ContextSnapshot): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: 'system', content: context.system }];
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

export function modelTools(context: ContextSnapshot) {
  return context.tools.map((tool) => ({
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export function contextBudget(input: BudgetInput = {}) {
  // Numeric callers historically supplied the already-reserved input limit.
  const options =
    typeof input === 'number' ? { totalTokens: input, outputTokens: 0, protocolTokens: 0 } : input;
  const total = options.totalTokens ?? 16384;
  const output = options.outputTokens ?? 4096;
  const protocol = options.protocolTokens ?? 1024;
  for (const value of [total, output, protocol]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Invalid context budget');
    }
  }
  const inputLimit = total - output - protocol;
  if (inputLimit <= 0) {
    throw new Error('No input budget remains');
  }
  if (options.counter && options.estimate) {
    throw new Error('Specify counter or estimate, not both');
  }
  const estimator = options.estimate ?? estimateTokens;
  function checkedCount(count: number): number {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error('Invalid token count');
    }
    return count;
  }
  const estimate = (value: unknown) => {
    if (options.counter) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return checkedCount(options.counter.countText(text ?? 'null'));
    }
    const count = estimator(value);
    if (!Number.isFinite(count) || count < 0) {
      throw new Error('Invalid token estimate');
    }
    return count;
  };
  const requestCost = (messages: readonly unknown[], tools: readonly unknown[]) => {
    if (options.counter) {
      return checkedCount(options.counter.countInput({ messages, tools }));
    }
    return estimate({ messages, tools }) + messages.length * 64;
  };
  const cost = (context: ContextSnapshot) =>
    requestCost(modelMessages(context), modelTools(context));
  function report(
    context: ContextSnapshot,
    before: number,
    removed: readonly string[] = [],
    retained: readonly string[] = [],
  ): ContextBudgetReport {
    let estimatorKind: ContextBudgetReport['estimatorKind'] = 'utf8_bytes_conservative';
    let estimateUnit: ContextBudgetReport['estimateUnit'] = 'utf8_bytes_with_overhead';
    if (options.counter) {
      estimatorKind = 'model_tokenizer';
      estimateUnit = 'tokens';
    } else if (options.estimate) {
      estimatorKind = 'injected';
      estimateUnit = 'estimator_units';
    }
    const messages = modelMessages(context);
    const components: Record<string, number> = {
      system: estimate(context.system),
      currentInput: 0,
      facts: estimate(context.facts ?? null),
      history: 0,
      tools: estimate(modelTools(context)),
      toolArguments: 0,
      toolResults: 0,
      evidence: 0,
      messageOverhead: options.counter ? 0 : messages.length * 64,
    };
    for (const fragment of context.fragments ?? []) {
      const category = fragment.source === 'evidence' ? 'evidence' : 'history';
      components[category]! += estimate(fragment);
    }
    for (const message of context.messages) {
      if (message.role === 'user') {
        components.currentInput! += estimate(message.text);
      } else if (message.role === 'tool') {
        const category =
          message.observation.toolName === 'search_evidence' ? 'evidence' : 'toolResults';
        components[category]! += estimate(message.observation.result);
      } else if (message.action.kind === 'tools') {
        components.toolArguments! += estimate(message.action.calls.map((call) => call.arguments));
      } else {
        components.history! += estimate(message.action.text);
      }
    }
    return {
      estimatedInput: cost(context),
      estimatedBeforeTrimming: before,
      inputLimit,
      reservedOutput: output,
      reservedProtocol: protocol,
      estimatorKind,
      estimateUnit,
      ...(options.counter ? { tokenizer: options.counter.identity } : {}),
      componentsAreApproximate: true,
      componentsAreAdditive: false,
      components,
      removed,
      retained,
    };
  }
  return { inputLimit, estimate, cost, requestCost, report };
}
