import type { AgentBusinessPort, LearningSnapshot } from '../../agent/learning/business-port.js';
import { createLearningRunner } from '../../agent/learning/learning-task.js';
import type { EventSink, Model } from '../../agent/contracts.js';
import { createConfiguredEngine } from './engines/factory.js';
import { loadModelConfig } from '../../infrastructure/models/model-config.js';
import type { AgentEngine } from '../../agent/engines/contracts.js';
import { createManualEngine } from '../../agent/engines/manual.js';

export function createLearningAgent(
  business: AgentBusinessPort,
  options: ({ engine: AgentEngine; model?: never } | { engine?: never; model?: Model }) & {
    configPath?: string;
    runtimePath?: string;
    events?: EventSink;
    onSnapshot?: (snapshot: LearningSnapshot) => void;
  } = {},
) {
  const selected =
    options.engine || options.model
      ? null
      : createConfiguredEngine({
          ...(options.configPath ? { configPath: options.configPath } : {}),
          ...(options.runtimePath ? { runtimePath: options.runtimePath } : {}),
        });
  const config = selected?.config ?? loadModelConfig(options.configPath);
  const engine = options.engine ?? selected?.engine ?? createManualEngine(options.model!);
  return createLearningRunner({
    business,
    ...(options.onSnapshot ? { onSnapshot: options.onSnapshot } : {}),
    engine,
    context: {
      totalTokens: config.contextTokens,
      outputTokens: config.maxOutputTokens,
      protocolTokens: config.protocolTokens ?? 1024,
    },
    limits: { modelTimeoutMs: config.modelTimeoutMs },
    ...(options.events ? { events: options.events } : {}),
  });
}
