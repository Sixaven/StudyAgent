import type { Model, TaskInput, TaskResult } from '../contracts.js';
import type { RuntimeDependencies } from '../runtime/runtime.js';

export type EngineName = 'manual' | 'langchain';

// 模型由引擎持有；两种引擎共用 finalReason 和 afterToolReason 交付策略，不暴露框架类型。
export type EngineDependencies = Omit<RuntimeDependencies, 'model'>;

export interface AgentEngine {
  readonly name: EngineName;
  readonly model: Model;
  run(
    input: TaskInput,
    dependencies: EngineDependencies,
    signal?: AbortSignal,
  ): Promise<TaskResult>;
}

// 保留旧的脚本模型注入方式；显式引擎和单独模型不能同时指定。
export type EngineSelection =
  | { engine: AgentEngine; model?: never }
  | { engine?: never; model: Model };
