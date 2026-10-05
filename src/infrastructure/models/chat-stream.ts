import { ModelProtocolError, type ModelAction, type ToolCallDelta } from '../../agent/contracts.js';
import { observeSafely } from '../../agent/streaming/contracts.js';

type PartialCall = { id: string; name: string; arguments: string };

/** Network chunks, UTF-8 characters, SSE frames and tool JSON all have different boundaries. */
export async function readChatStream(
  response: Response,
  signal: AbortSignal,
  onDelta?: (text: string) => void,
  onUsage?: (usage: unknown) => void,
  onToolCallDelta?: (delta: ToolCallDelta) => void,
): Promise<ModelAction> {
  if (!response.body) {
    throw new ModelProtocolError('Missing response body');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const calls = new Map<number, PartialCall>();
  let buffer = '';
  let text = '';
  let finish: string | null = null;
  let done = false;
  let bytes = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });

  function frame(value: string): void {
    signal.throwIfAborted();
    const data = value
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) {
      return;
    }
    if (data === '[DONE]') {
      done = true;
      return;
    }
    if (done) {
      throw new ModelProtocolError('Data after stream completion');
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new ModelProtocolError('Invalid SSE JSON');
    }
    if (!chunk || !Array.isArray(chunk.choices) || chunk.error) {
      throw new ModelProtocolError('Invalid response envelope');
    }
    if (chunk.usage) {
      onUsage?.(chunk.usage);
    }
    if (chunk.choices.length === 0) {
      return; // Compatible APIs may send a final usage-only frame.
    }
    if (chunk.choices.length !== 1 || chunk.choices[0].index !== 0 || finish !== null) {
      throw new ModelProtocolError('Unexpected completion choice');
    }
    const choice = chunk.choices[0];
    const delta = choice.delta;
    if (!delta || typeof delta !== 'object') {
      throw new ModelProtocolError('Missing delta');
    }
    if (delta.content !== undefined && delta.content !== null) {
      if (typeof delta.content !== 'string') {
        throw new ModelProtocolError('Invalid text delta');
      }
      text += delta.content;
      observeSafely(() => onDelta?.(delta.content));
    }
    if (delta.tool_calls !== undefined) {
      if (!Array.isArray(delta.tool_calls)) {
        throw new ModelProtocolError('Invalid tool delta');
      }
      for (const item of delta.tool_calls) {
        if (!Number.isSafeInteger(item.index) || item.index < 0 || item.index > 127) {
          throw new ModelProtocolError('Invalid tool index');
        }
        if (item.type !== undefined && item.type !== 'function') {
          throw new ModelProtocolError('Unsupported tool type');
        }
        const call = calls.get(item.index) ?? { id: '', name: '', arguments: '' };
        const toolDelta: {
          index: number;
          id?: string;
          nameDelta?: string;
          argumentsDelta?: string;
        } = { index: item.index };
        if (item.id !== undefined) {
          if (typeof item.id !== 'string' || (call.id && call.id !== item.id)) {
            throw new ModelProtocolError('Invalid tool identity');
          }
          call.id = item.id;
          toolDelta.id = item.id;
        }
        if (item.function !== undefined) {
          if (!item.function || typeof item.function !== 'object') {
            throw new ModelProtocolError('Invalid tool function');
          }
          for (const key of ['name', 'arguments'] as const) {
            const part = item.function[key];
            if (part !== undefined) {
              if (typeof part !== 'string') {
                throw new ModelProtocolError('Invalid tool argument fragment');
              }
              call[key] += part;
              if (key === 'name') {
                toolDelta.nameDelta = part;
              } else {
                toolDelta.argumentsDelta = part;
              }
            }
          }
        }
        calls.set(item.index, call);
        if (!signal.aborted) {
          observeSafely(() => onToolCallDelta?.(toolDelta));
        }
      }
    }
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      if (!['stop', 'tool_calls'].includes(choice.finish_reason)) {
        throw new ModelProtocolError('Truncated or unsupported completion');
      }
      finish = choice.finish_reason;
    }
  }

  try {
    while (!done) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) {
        buffer += decoder.decode();
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > 2 * 1024 * 1024) {
        throw new ModelProtocolError('Model response too large');
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const value = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        frame(value);
      }
    }
    if (!done || !finish) {
      throw new ModelProtocolError('Incomplete model stream');
    }
    signal.throwIfAborted();
    if (finish === 'stop' && calls.size === 0 && text.trim()) {
      return { kind: 'final', text };
    }
    if (finish !== 'tool_calls' || calls.size === 0) {
      throw new ModelProtocolError('Inconsistent completion');
    }
    const seen = new Set<string>();
    const complete = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call], position) => {
        if (index !== position || !call.id || !call.name || seen.has(call.id)) {
          throw new ModelProtocolError('Incomplete tool identity');
        }
        seen.add(call.id);
        let argumentsValue;
        try {
          argumentsValue = JSON.parse(call.arguments);
        } catch {
          throw new ModelProtocolError('Incomplete tool arguments');
        }
        return { callId: call.id, name: call.name, arguments: argumentsValue };
      });
    return { kind: 'tools', calls: complete };
  } catch (error) {
    if (signal.aborted) {
      signal.throwIfAborted();
    }
    if (error instanceof ModelProtocolError) {
      throw error;
    }
    throw new ModelProtocolError('Invalid model stream');
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
