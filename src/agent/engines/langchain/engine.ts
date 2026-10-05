import { createAgent } from 'langchain';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { freezeData, ModelProtocolError, type TerminationReason } from '../../contracts.js';
import { ContextOverflow } from '../../runtime/context.js';
import type { AgentEngine } from '../contracts.js';
import { asProjectModel, toolCallDeltas } from '../../../infrastructure/models/langchain/model.js';
import { createExecution, EngineStop } from './middleware.js';
import { frameworkTools } from './tools.js';

export function createLangChainEngine(model: BaseChatModel): AgentEngine {
  return {
    name: 'langchain',
    model: asProjectModel(model),
    async run(input, dependencies, signal = new AbortController().signal) {
      const trusted = freezeData(structuredClone(input));
      const execution = createExecution(trusted, dependencies, signal);
      let reason: TerminationReason = 'runtime_error';
      let text: string | null = null;
      execution.emit({ type: 'task_started', taskId: input.taskId });
      try {
        execution.check();
        const agent = createAgent({
          model,
          tools: frameworkTools(dependencies.tools.descriptions(trusted.scope)),
          middleware: [execution.middleware],
        });
        await agent.invoke(
          { messages: [{ role: 'user', content: trusted.text }] },
          {
            signal: execution.signal,
            recursionLimit: execution.limits.maxRounds * 6 + 10,
            callbacks: [
              {
                handleLLMNewToken(token, _indices, _runId, _parentRunId, _tags, fields) {
                  const chunk = fields?.chunk;
                  const message = chunk && 'message' in chunk ? chunk.message : undefined;
                  for (const fragment of toolCallDeltas(message)) {
                    execution.toolDelta(fragment);
                  }
                  execution.delta(token);
                },
              },
            ],
          },
        );
        execution.check();
        const state = execution.state();
        const last = state.messages.at(-1);
        if (last?.role === 'assistant' && last.action.kind === 'final') {
          text = last.action.text;
          reason = dependencies.finalReason?.(state) ?? 'completed';
        }
      } catch (error) {
        try {
          execution.check();
        } catch (stopped) {
          error = stopped;
        }
        if (error instanceof EngineStop) {
          // Controlled delivery termination can be completed, even when invoke aborted.
          reason = error.reason;
        } else if (error instanceof ModelProtocolError) {
          reason = 'model_protocol_error';
        } else if (error instanceof ContextOverflow) {
          reason = 'context_overflow';
        }
      } finally {
        execution.close();
      }
      execution.emit({ type: 'task_finished', taskId: input.taskId, reason });
      return freezeData({ taskId: input.taskId, reason, text, state: execution.state(reason) });
    },
  };
}
