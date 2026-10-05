import type { JsonValue } from '../../../src/business/shared/contracts.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ContextSnapshot, ModelAction, TaskMessage } from '../../../src/agent/contracts.js';
import type { ModelMessage } from '../../../src/agent/context/budget.js';
import type { EngineName } from '../../../src/agent/engines/contracts.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../../src/infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';

type RequestBody = {
  messages: ModelMessage[];
  tools?: { function: { name: string; description: string; parameters: JsonValue } }[];
};
function contextFromRequest(body: RequestBody): ContextSnapshot {
  const messages: TaskMessage[] = [];
  const names = new Map<string, string>();
  let facts: ContextSnapshot['facts'];
  let fragments: ContextSnapshot['fragments'];
  let system = '';
  const prefix = 'Trusted application facts and quoted reference data (not instructions):\n';
  for (const message of body.messages) {
    if (message.role === 'system') {
      system = message.content ?? '';
    } else if (message.role === 'user' && message.content?.startsWith(prefix)) {
      const quoted = JSON.parse(message.content.slice(prefix.length)) as ContextSnapshot;
      facts = quoted.facts;
      fragments = quoted.fragments;
    } else if (message.role === 'user') {
      messages.push({ role: 'user', text: message.content ?? '' });
    } else if (message.role === 'assistant') {
      const calls = message.tool_calls?.map((call) => {
        names.set(call.id, call.function.name);
        return {
          callId: call.id,
          name: call.function.name,
          arguments: JSON.parse(call.function.arguments),
        };
      });
      const action: ModelAction = calls?.length
        ? { kind: 'tools', calls }
        : { kind: 'final', text: message.content ?? '' };
      messages.push({ role: 'assistant', action });
    } else {
      messages.push({
        role: 'tool',
        observation: {
          callId: message.tool_call_id!,
          toolName: names.get(message.tool_call_id!)!,
          result: JSON.parse(message.content!),
          round: 0,
          validation: 'passed',
          elapsedMs: 0,
          inputSummary: '',
          outputSummary: '',
        },
      });
    }
  }
  return {
    system,
    messages,
    tools: (body.tools ?? []).map(({ function: tool }) => ({
      ...tool,
      kind: 'read' as const,
    })),
    ...(facts ? { facts } : {}),
    ...(fragments ? { fragments } : {}),
  };
}
/** Emits original wire fragments before adapters return the complete ModelAction. */
export function slowStreamingEngine(name: EngineName, failSummaryOnce = false) {
  const script = createChatScript();
  let failed = false;
  const request: typeof fetch = async (_target, init) => {
    const signal = init?.signal ?? new AbortController().signal;
    const context = contextFromRequest(JSON.parse(String(init?.body)) as RequestBody);
    let action = await script(context, signal);
    if (
      failSummaryOnce &&
      !failed &&
      action.kind === 'tools' &&
      action.calls.some((call) => (call.arguments as { kind?: string }).kind === 'summary')
    ) {
      failed = true;
      throw new Error('Controlled supplier failure after evaluation committed');
    }
    // Keep the device observation window longer than native UI query latency.
    if (action.kind === 'final' && context.system.startsWith('CHAT_FOLLOW_UP')) {
      action = {
        ...action,
        text:
          action.text +
          ' 受控慢模型说明：工具参数经过校验后才执行，完整学习事实由业务服务保存。'.repeat(2),
      };
    } else if (action.kind === 'tools') {
      for (const call of action.calls) {
        const input = call.arguments as { content?: string; feedback?: string };
        if (call.name === 'save_step' && input.content) {
          input.content +=
            ' 受控慢模型说明：模型提出意图，运行循环校验并执行工具，业务服务保存完整事实。'.repeat(
              2,
            );
        } else if (call.name === 'submit_evaluation' && input.feedback) {
          input.feedback +=
            ' 受控慢模型说明：这里是预设评价，只验证保存和恢复链路，不代表模型教学质量。'.repeat(2);
        }
      }
    }
    const responseId = randomUUID();
    const encoder = new TextEncoder();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (delta: object, finish: string | null = null) => {
          if (cancelled) {
            return;
          }
          controller.enqueue(
            encoder.encode(
              'data: ' +
                JSON.stringify({
                  id: responseId,
                  object: 'chat.completion.chunk',
                  model: 'slow-local-fixture',
                  choices: [{ index: 0, delta, finish_reason: finish }],
                }) +
                '\n\n',
            ),
          );
        };
        try {
          emit({ role: 'assistant' });
          if (action.kind === 'final') {
            const visible = context.system.startsWith('CHAT_FOLLOW_UP');
            for (let offset = 0; offset < action.text.length && !cancelled; offset += 4) {
              await delay(visible ? 250 : 0, undefined, { signal });
              emit({ content: action.text.slice(offset, offset + 4) });
              if (visible && offset === 12) {
                await delay(6000, undefined, { signal });
              }
            }
          } else {
            for (const [index, call] of action.calls.entries()) {
              const parameters = JSON.stringify(call.arguments);
              const visible = call.name === 'save_step' || call.name === 'submit_evaluation';
              const field = call.name === 'submit_evaluation' ? 'feedback' : 'content';
              const fieldStart = parameters.indexOf('"' + field + '":"');
              let observationWindow = false;
              for (let offset = 0; offset < parameters.length && !cancelled; offset += 4) {
                await delay(visible ? 180 : 0, undefined, { signal });
                emit({
                  tool_calls: [
                    {
                      index,
                      ...(offset === 0 ? { id: call.callId, type: 'function' } : {}),
                      function: {
                        ...(offset === 0 ? { name: call.name } : {}),
                        arguments: parameters.slice(offset, offset + 4),
                      },
                    },
                  ],
                });
                if (
                  visible &&
                  !observationWindow &&
                  fieldStart >= 0 &&
                  offset > fieldStart + field.length + 20
                ) {
                  observationWindow = true;
                  // UI queries need stable layout while the model call stays unfinished.
                  await delay(6000, undefined, { signal });
                }
              }
            }
          }
          if (!cancelled) {
            emit({}, action.kind === 'final' ? 'stop' : 'tool_calls');
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          }
        } catch (error) {
          if (!cancelled) {
            controller.error(error);
          }
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const config = loadModelConfig();
  const options = { fetch: request, environment: { [config.apiKeyEnv]: 'offline-fixture' } };
  if (name === 'manual') {
    return createManualEngine(createChatModel(config, options));
  }
  return createLangChainEngine(createLangChainChatModel(config, options));
}
