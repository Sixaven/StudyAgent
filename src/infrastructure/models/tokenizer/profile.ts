import type { ModelVisibleInput } from '../../../agent/context/counting/contracts.js';

export const PROFILE = 'deepseek-v41-text';
export const RESOURCE_REVISION = '8cadfede7063c896b944e7bae05daa3549ae97ea';
export const TEMPLATE_REVISION = 'visible-fields-v1-approximate';
export const MODELS = ['deepseek-v4-flash', 'deepseek-flash', 'deepseek-v4.1-flash'];

/** Visible-field estimate, not the provider's private prompt serialization.
 * Eight tokens per message cover role/separators; three reserve the generation
 * prefix. The separate protocol reserve covers unobservable provider wrapping.
 */
export function countVisibleInput(input: ModelVisibleInput, countText: (text: string) => number) {
  let total = 3;
  for (const value of input.messages) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Tokenizer expects text-only messages');
    }
    const message = value as Record<string, unknown>;
    if (!['system', 'user', 'assistant', 'tool'].includes(String(message.role))) {
      throw new Error('Unsupported tokenizer message role');
    }
    const allowed = ['role', 'content', 'tool_calls', 'tool_call_id', 'name'];
    if (Object.keys(message).some((key) => !allowed.includes(key))) {
      throw new Error('Unsupported tokenizer message field');
    }
    if (message.content !== null && typeof message.content !== 'string') {
      throw new Error('Tokenizer expects text-only content');
    }
    total += 8;
    if (typeof message.content === 'string') {
      total += countText(message.content);
    }
    for (const key of ['tool_calls', 'tool_call_id', 'name']) {
      if (message[key] !== undefined) {
        total += countText(JSON.stringify({ [key]: message[key] }));
      }
    }
  }
  if (input.tools.length) {
    total += countText(JSON.stringify(input.tools));
  }
  return total;
}
