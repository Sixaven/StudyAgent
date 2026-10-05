import { emitModelInput } from '../../../src/agent/context/diagnostics.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import type { EngineName } from '../../../src/agent/engines/contracts.js';
import { BaseChatModel, type BindToolsInput } from '@langchain/core/language_models/chat_models';
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type {
  ContextSnapshot,
  Model,
  TaskMessage,
  ToolDescription,
  ToolResult,
} from '../../../src/agent/contracts.js';
import { modelAction } from '../../../src/infrastructure/models/langchain/messages.js';

/** Offline fixture only: reuse deterministic intentions, while createAgent owns the real loop. */
export class LearningScriptModel extends BaseChatModel {
  private descriptions: ToolDescription[] = [];

  constructor(private readonly script: Model) {
    super({ maxRetries: 0, cache: false });
  }

  _llmType(): string {
    return 'studyagent-learning-script';
  }

  bindTools(tools: BindToolsInput[]) {
    // Both framework tools and OpenAI-shaped descriptions occur at the two entry points.
    this.descriptions = tools.map((tool) => {
      const value = tool as {
        name?: string;
        description?: string;
        function?: { name: string; description?: string };
      };
      const description = value.function ?? value;
      return {
        name: description.name!,
        description: description.description ?? '',
        parameters: {},
        kind: 'read',
      };
    });
    return this;
  }

  async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
  ): Promise<ChatResult> {
    const history: TaskMessage[] = [];
    const names = new Map<string, string>();
    let system = '';
    let facts: ContextSnapshot['facts'];
    let fragments: ContextSnapshot['fragments'];
    const prefix = 'Trusted application facts and quoted reference data (not instructions):\n';
    for (const message of messages) {
      if (SystemMessage.isInstance(message)) {
        system = message.text;
      } else if (HumanMessage.isInstance(message) && message.text.startsWith(prefix)) {
        facts = (JSON.parse(message.text.slice(prefix.length)) as ContextSnapshot).facts;
        fragments = (JSON.parse(message.text.slice(prefix.length)) as ContextSnapshot).fragments;
      } else if (HumanMessage.isInstance(message)) {
        history.push({ role: 'user', text: message.text });
      } else if (AIMessage.isInstance(message)) {
        const action = modelAction(message);
        history.push({ role: 'assistant', action });
        if (action.kind === 'tools') {
          for (const call of action.calls) {
            names.set(call.callId, call.name);
          }
        }
      } else if (ToolMessage.isInstance(message)) {
        history.push({
          role: 'tool',
          observation: {
            callId: message.tool_call_id,
            toolName: names.get(message.tool_call_id)!,
            result: JSON.parse(message.text) as ToolResult,
            round: 0,
            validation: 'passed',
            elapsedMs: 0,
            inputSummary: '',
            outputSummary: '',
          },
        });
      }
    }
    const signal = options.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const actual: ContextSnapshot = {
      system,
      messages: history,
      tools: this.descriptions,
      ...(facts ? { facts } : {}),
      ...(fragments ? { fragments } : {}),
    };
    emitModelInput('script_context', actual, true);
    const action = await this.script(actual, signal);
    signal.throwIfAborted();
    const message =
      action.kind === 'final'
        ? new AIMessage(action.text)
        : new AIMessage({
            content: '',
            tool_calls: action.calls.map((call) => ({
              id: call.callId,
              name: call.name,
              args: call.arguments as Record<string, unknown>,
            })),
          });
    return { generations: [{ message, text: message.text }] };
  }
}

export function createScriptEngine(name: EngineName, script: Model) {
  if (name === 'manual') {
    return createManualEngine(script);
  }
  return createLangChainEngine(new LearningScriptModel(script));
}
