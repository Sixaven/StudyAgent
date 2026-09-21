import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import {
  ModelProtocolError,
  type ContextSnapshot,
  type ModelAction,
} from '../../../agent/contracts.js';

import { modelMessages } from '../../../agent/context/budget.js';

export function langchainMessages(context: ContextSnapshot): BaseMessage[] {
  return modelMessages(context).map((message): BaseMessage => {
    if (message.role === 'system') {
      return new SystemMessage(message.content ?? '');
    }
    if (message.role === 'user') {
      return new HumanMessage(message.content ?? '');
    }
    if (message.role === 'tool') {
      return new ToolMessage({
        tool_call_id: message.tool_call_id!,
        content: message.content ?? '',
      });
    }
    return new AIMessage({
      content: message.content ?? '',
      ...(message.tool_calls
        ? {
            tool_calls: message.tool_calls.map((call) => ({
              id: call.id,
              name: call.function.name,
              args: JSON.parse(call.function.arguments) as Record<string, unknown>,
            })),
          }
        : {}),
    });
  });
}

export function modelAction(message: AIMessage): ModelAction {
  const finish = message.response_metadata.finish_reason;
  if (
    message.invalid_tool_calls?.length ||
    (finish && finish !== 'stop' && finish !== 'tool_calls')
  ) {
    throw new ModelProtocolError('Incomplete model response');
  }
  const calls = message.tool_calls ?? [];
  if (calls.length) {
    const ids = new Set<string>();
    for (const call of calls) {
      if (
        !call.id?.trim() ||
        !call.name?.trim() ||
        ids.has(call.id) ||
        !call.args ||
        typeof call.args !== 'object' ||
        Array.isArray(call.args)
      ) {
        throw new ModelProtocolError('Invalid tool call');
      }
      ids.add(call.id);
    }
    return {
      kind: 'tools',
      calls: calls.map((call) => ({ callId: call.id!, name: call.name, arguments: call.args })),
    };
  }
  if (!message.text.trim()) {
    throw new ModelProtocolError('Empty model response');
  }
  return { kind: 'final', text: message.text };
}
