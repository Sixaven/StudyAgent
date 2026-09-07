import type { Model } from '../contracts.js';
import { runTask } from '../runtime/runtime.js';
import type { AgentEngine } from './contracts.js';

export function createManualEngine(model: Model): AgentEngine {
  return {
    name: 'manual',
    model,
    run(input, dependencies, signal) {
      return runTask(input, { ...dependencies, model }, signal);
    },
  };
}
