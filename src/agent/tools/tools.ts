import { BusinessError, type JsonValue } from '../../business/shared/contracts.js';
import {
  freezeData,
  type TaskAction,
  type TaskScope,
  type ToolCall,
  type ToolDescription,
  type ToolExecutionObservation,
  type ToolResult,
} from '../contracts.js';

import { ToolError, ToolInputError, businessFailure } from './tool-errors.js';
export { ToolInputError } from './tool-errors.js';

export interface ToolExecutionContext {
  readonly scope: TaskScope;
  readonly operationId: string;
  readonly signal: AbortSignal;
  readonly callId: string;
  readonly round: number;
  readonly runtimeTaskId?: string;
  readonly toolIndex?: number;
}
export interface ToolDefinition {
  readonly description: ToolDescription;
  readonly actions: readonly TaskAction[];
  /** Throw ToolInputError for safe guidance; unexpected exceptions remain private. */
  readonly validate: (input: unknown) => JsonValue;
  /** Return only data intended for the model; raw infrastructure responses are forbidden. */
  readonly execute: (
    input: JsonValue,
    context: ToolExecutionContext,
  ) => ToolResult | Promise<ToolResult>;
}
export interface ToolInvocation {
  readonly scope: TaskScope;
  readonly round: number;
  readonly operationId: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  readonly runtimeTaskId?: string;
  readonly toolIndex?: number;
}
const reservedKeys = [
  'userId',
  'sessionId',
  'stepId',
  'requestId',
  'taskId',
  'operationId',
  'answer',
  'callId',
  'round',
  'runtimeTaskId',
  'toolIndex',
  'sourceId',
  'draftId',
];

export function createToolRegistry(definitions: readonly ToolDefinition[]) {
  const registry = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    const name = definition.description.name;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || registry.has(name)) {
      throw new Error('Tool names must be valid and unique');
    }
    registry.set(
      name,
      Object.freeze({
        ...definition,
        description: freezeData(structuredClone(definition.description)),
        actions: Object.freeze([...definition.actions]),
      }),
    );
  }

  function descriptions(scope: TaskScope): readonly ToolDescription[] {
    return Object.freeze(
      [...registry.values()]
        .filter((tool) => tool.actions.includes(scope.action))
        .map((tool) => tool.description),
    );
  }

  async function execute(
    call: ToolCall,
    invocation: ToolInvocation,
  ): Promise<ToolExecutionObservation> {
    const startedAt = performance.now();
    let validation: ToolExecutionObservation['validation'] = 'not_run';

    function observe(result: ToolResult): ToolExecutionObservation {
      return freezeData({
        callId: call.callId,
        toolName: call.name,
        round: invocation.round,
        validation,
        result: structuredClone(result),
        elapsedMs: Math.max(0, performance.now() - startedAt),
        inputSummary: '[parameters omitted]',
        outputSummary: result.status,
      });
    }

    const definition = registry.get(call.name);
    if (!definition) {
      validation = 'rejected';
      return observe({
        status: 'not_found',
        reason: 'Unknown tool',
        hint: '只调用本次模型输入中列出的工具，不要自行生成工具名。',
      });
    }
    if (!definition.actions.includes(invocation.scope.action)) {
      validation = 'rejected';
      return observe({
        status: 'not_allowed',
        reason: 'Tool is not allowed for this action',
        hint: '选择当前动作允许的工具；不要用其他动作的写入工具推进会话。',
      });
    }
    if (invocation.signal.aborted) {
      return observe({ status: 'unavailable', reason: 'Call cancelled before execution' });
    }

    let input: JsonValue;
    try {
      if (call.arguments !== null && typeof call.arguments === 'object') {
        for (const key of reservedKeys) {
          if (Object.hasOwn(call.arguments, key)) {
            throw new ToolInputError(
              '该字段由应用提供，模型不能指定或覆盖。',
              key,
              '删除该字段，仅提交工具声明的参数；原始答案和作用域由应用注入。',
            );
          }
        }
      }
      input = freezeData(structuredClone(definition.validate(call.arguments)));
      validation = 'passed';
    } catch (error) {
      validation = 'rejected';
      if (error instanceof ToolInputError) {
        return observe(error.result());
      }
      return observe({
        status: 'invalid_input',
        reason: 'Invalid tool parameters',
        hint: 'Check the tool parameter schema. If the same valid input fails again, report the failure.',
      });
    }

    const timeoutMs = invocation.timeoutMs ?? 10_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return observe({ status: 'invalid_input', reason: 'Invalid call timeout' });
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onCancel: () => void = () => {};
    const interrupted = new Promise<ToolResult>((resolve) => {
      onCancel = () => {
        controller.abort();
        resolve({ status: 'unavailable', reason: 'Call cancelled' });
      };
      invocation.signal.addEventListener('abort', onCancel, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: 'timeout', reason: 'Tool call timed out' });
      }, timeoutMs);
    });

    try {
      const result = definition.execute(input, {
        scope: freezeData(structuredClone(invocation.scope)),
        operationId: invocation.operationId,
        signal: controller.signal,
        callId: call.callId,
        round: invocation.round,
        ...(invocation.runtimeTaskId !== undefined
          ? { runtimeTaskId: invocation.runtimeTaskId }
          : {}),
        ...(invocation.toolIndex !== undefined ? { toolIndex: invocation.toolIndex } : {}),
      });
      // A synchronous transaction has already completed. Never report it as rolled back.
      if (!(result instanceof Promise)) {
        return observe(result);
      }
      return observe(await Promise.race([result, interrupted]));
    } catch (error) {
      if (error instanceof ToolError) {
        return observe(error.result());
      }
      if (error instanceof BusinessError) {
        return observe(businessFailure(error.code));
      }
      return observe({ status: 'internal_error', reason: 'Tool execution failed' });
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      invocation.signal.removeEventListener('abort', onCancel);
    }
  }
  return Object.freeze({ descriptions, execute });
}
export type ToolRegistry = ReturnType<typeof createToolRegistry>;
