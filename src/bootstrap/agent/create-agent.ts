import type { TaskInput } from '../../agent/contracts.js';
import { runTask, type RuntimeDependencies } from '../../agent/runtime/runtime.js';

import { createContextBuilder, type ContextOptions } from '../../agent/runtime/context.js';
export function createAgent(
  dependencies: Omit<RuntimeDependencies, 'buildContext'> & {
    buildContext?: RuntimeDependencies['buildContext'];
    context?: ContextOptions;
  },
) {
  const boundDependencies = Object.freeze({
    ...dependencies,
    buildContext: dependencies.buildContext ?? createContextBuilder(dependencies.context),
  });
  return {
    run(input: TaskInput, signal?: AbortSignal) {
      return runTask(input, boundDependencies, signal);
    },
  };
}
