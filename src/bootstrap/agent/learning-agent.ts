import type { AgentBusinessPort, LearningSnapshot } from '../../agent/learning/business-port.js';
import { createLearningRunner } from '../../agent/learning/learning-task.js';
import type { EventSink, Model } from '../../agent/contracts.js';
import { createChatModel } from '../../infrastructure/models/chat-model.js';
import { loadModelConfig } from '../../infrastructure/models/model-config.js';
import type { AgentEngine } from '../../agent/engines/contracts.js';
import { createManualEngine } from '../../agent/engines/manual.js';

export function createLearningAgent(
  business: AgentBusinessPort,
  options: ({ engine: AgentEngine; model?: never } | { engine?: never; model?: Model }) & {
    configPath?: string;
    events?: EventSink;
    onSnapshot?: (snapshot: LearningSnapshot) => void;
  } = {},
) {
  const config = loadModelConfig(options.configPath);
  return createLearningRunner({
    business,
    ...(options.onSnapshot ? { onSnapshot: options.onSnapshot } : {}),
    engine: options.engine ?? createManualEngine(options.model ?? createChatModel(config)),
    context: { totalTokens: config.contextTokens, outputTokens: config.maxOutputTokens },
    limits: { modelTimeoutMs: config.modelTimeoutMs },
    ...(options.events ? { events: options.events } : {}),
  });
}
