import { contextBudget } from '../../agent/context/budget.js';
import {
  emitModelDiagnostic,
  modelCallScope,
  ModelContextOverflow,
} from '../../agent/context/diagnostics.js';
import type { ContextBudgetReport } from '../../agent/contracts.js';
import type { ModelConfig } from './model-config.js';
import { configuredTokenCounter } from './tokenizer/counter.js';

export function checkRequest(config: ModelConfig, body: Record<string, unknown>) {
  if (!Array.isArray(body.messages)) {
    throw new Error('Expected chat messages');
  }
  if (body.tools !== undefined && !Array.isArray(body.tools)) {
    throw new Error('Expected model tools array');
  }
  const allowed = [
    'model',
    'messages',
    'tools',
    'tool_choice',
    'stream',
    'stream_options',
    'temperature',
    'max_tokens',
    'max_completion_tokens',
    'thinking',
  ];
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new Error('Unsupported model request field for tokenizer profile');
  }
  const counter = configuredTokenCounter(config);
  const scoped = modelCallScope.getStore()?.budget;
  const options =
    typeof scoped === 'number'
      ? { totalTokens: scoped, outputTokens: 0, protocolTokens: 0 }
      : scoped;
  if (
    counter &&
    options?.counter &&
    (counter.identity.profile !== options.counter.identity.profile ||
      counter.identity.tokenizerRevision !== options.counter.identity.tokenizerRevision ||
      counter.identity.templateRevision !== options.counter.identity.templateRevision)
  ) {
    throw new Error('Model tokenizer identity does not match call profile');
  }
  const accounting = contextBudget({
    totalTokens: config.contextTokens,
    outputTokens: config.maxOutputTokens,
    protocolTokens: config.protocolTokens ?? 1024,
    ...options,
    // Only explicit injected estimators select the low-level compatibility path.
    ...(counter && !options?.estimate ? { counter: options?.counter ?? counter } : {}),
  });
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const estimatedInput = accounting.requestCost(body.messages, tools);
  const basis = accounting.report({ system: '', messages: [], tools: [] }, estimatedInput);
  // Respect the output reservation actually sent, even if a caller supplied a
  // smaller reservation during content selection.
  const sentOutput = body.max_completion_tokens ?? body.max_tokens ?? config.maxOutputTokens;
  if (!Number.isSafeInteger(sentOutput) || Number(sentOutput) <= 0) {
    throw new Error('Invalid model output reservation');
  }
  const extraOutput =
    typeof sentOutput === 'number' ? Math.max(0, sentOutput - (basis.reservedOutput ?? 0)) : 0;
  const budget: ContextBudgetReport = {
    ...basis,
    estimatedInput,
    inputLimit: accounting.inputLimit - extraOutput,
    reservedOutput: (basis.reservedOutput ?? 0) + extraOutput,
    components: {
      messages: accounting.estimate(body.messages),
      tools: accounting.estimate(tools),
      messageOverhead: basis.estimateUnit === 'tokens' ? 0 : body.messages.length * 64,
    },
  };
  const overflow = estimatedInput > budget.inputLimit;
  const scope = modelCallScope.getStore();
  if (scope) {
    scope.requestBudget = budget;
  }
  emitModelDiagnostic({
    outcome: overflow ? 'overflow' : 'checked',
    rejectionSource: overflow ? 'local' : null,
    budget,
  });
  if (overflow) {
    throw new ModelContextOverflow('local');
  }
  return budget;
}

export function reportUsage(value: unknown, budget: ContextBudgetReport): void {
  const data = value as Record<string, unknown> | null | undefined;
  const input = data?.prompt_tokens ?? data?.input_tokens;
  const output = data?.completion_tokens ?? data?.output_tokens;
  const total = data?.total_tokens;
  const count = (value: unknown): number | null =>
    Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
  const inputTokens = count(input),
    outputTokens = count(output),
    totalTokens = count(total);
  const valid = inputTokens !== null || outputTokens !== null || totalTokens !== null;
  emitModelDiagnostic({
    outcome: 'usage',
    rejectionSource: null,
    budget,
    usage: valid ? { inputTokens, outputTokens, totalTokens } : null,
  });
}

/** Bound error consumption; unrecognized bodies never enter logs or public errors. */
export async function rejectResponse(
  response: Response,
  budget: ContextBudgetReport,
): Promise<never> {
  const reader = response.body?.getReader();
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    if (reader) {
      while (length <= 8192) {
        const part = await reader.read();
        if (part.done) {
          break;
        }
        length += part.value.length;
        if (length <= 8192) {
          chunks.push(part.value);
        }
      }
    }
  } catch {
    // Malformed error streams remain ordinary provider errors.
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
  let overflow = false;
  if (length <= 8192) {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const codes = [
        'context_length_exceeded',
        'context_window_exceeded',
        'max_context_length_exceeded',
      ];
      overflow = codes.includes(body?.error?.code) || codes.includes(body?.error?.type);
    } catch {
      // HTTP status alone is not evidence of context exhaustion.
    }
  }
  emitModelDiagnostic({
    outcome: overflow ? 'overflow' : 'provider_error',
    rejectionSource: 'provider',
    budget,
  });
  if (overflow) {
    throw new ModelContextOverflow('provider');
  }
  throw new Error('Model HTTP request failed (' + response.status + ')');
}
