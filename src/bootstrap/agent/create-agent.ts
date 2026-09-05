import type { TaskInput } from '../../agent/contracts.js';
import { runTask, type RuntimeDependencies } from '../../agent/runtime/runtime.js';

/** M1's context strategy is injected; budgeted selection is a separate M2 task. */
export function createAgent(dependencies: RuntimeDependencies) {
  const boundDependencies = Object.freeze({ ...dependencies });
  return {
    run(input: TaskInput, signal?: AbortSignal) {
      return runTask(input, boundDependencies, signal);
    },
  };
}
