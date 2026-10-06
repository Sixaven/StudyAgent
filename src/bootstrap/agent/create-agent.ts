import type { TaskInput } from '../../agent/contracts.js';
import type { EngineDependencies, EngineSelection } from '../../agent/engines/contracts.js';
import { createManualEngine } from '../../agent/engines/manual.js';

import { createContextBuilder, type ContextOptions } from '../../agent/runtime/context.js';
export function createAgent(
  dependencies: EngineSelection &
    Omit<EngineDependencies, 'buildContext'> & {
      buildContext?: EngineDependencies['buildContext'];
      context?: ContextOptions;
    },
) {
  const engine = dependencies.engine ?? createManualEngine(dependencies.model);
  const modelBudget = dependencies.modelBudget ?? dependencies.context;
  const boundDependencies = Object.freeze({
    ...dependencies,
    ...(modelBudget ? { modelBudget } : {}),
    buildContext: dependencies.buildContext ?? createContextBuilder(dependencies.context),
  });
  return {
    run(input: TaskInput, signal?: AbortSignal) {
      return engine.run(input, boundDependencies, signal);
    },
  };
}
