import type { ToolResult, ToolStatus } from '../contracts.js';
import type { BusinessErrorCode } from '../../business/shared/contracts.js';

/** Authored guidance only: never construct this from database or provider error messages. */
export class ToolError extends Error {
  constructor(
    readonly status: Exclude<ToolStatus, 'success'>,
    reason: string,
    readonly hint: string,
    readonly field?: string,
  ) {
    super(reason);
  }

  result(): ToolResult {
    return {
      status: this.status,
      reason: this.message,
      hint: this.hint,
      ...(this.field ? { field: this.field } : {}),
    };
  }
}

export class ToolInputError extends ToolError {
  constructor(reason: string, field: string, hint: string) {
    super('invalid_input', reason, hint, field);
  }
}

/** Fallback for service rejections without a public domain-specific error contract. */
export function businessFailure(code: BusinessErrorCode): ToolResult {
  const guidance: Record<BusinessErrorCode, { reason: string; hint: string }> = {
    invalid_input: {
      reason: '业务服务拒绝了输入，未提供可公开的字段详情。',
      hint: '检查工具字段约束；相同合法参数再次失败时报告问题，不猜测隐藏字段。',
    },
    conflict: {
      reason: '业务状态或操作重放与当前请求冲突。',
      hint: '不要更换操作标识强行重写；保留已保存结果，结束本次操作并让用户恢复会话。',
    },
    not_found: {
      reason: '业务服务未找到当前作用域内的资源。',
      hint: '说明资源不可用，让用户重新打开会话；不要猜测其他用户或资源标识。',
    },
    not_allowed: {
      reason: '业务服务不允许当前操作。',
      hint: '停止该操作，说明当前动作不允许执行此能力。',
    },
    unavailable: {
      reason: '业务服务暂时不可用。',
      hint: '说明暂时无法完成操作，不将服务不可用当作无资料或写入成功。',
    },
    internal_error: {
      reason: '业务服务发生内部错误。',
      hint: '报告操作失败，不重复写入或推断隐藏错误细节。',
    },
  };
  return { status: code, ...guidance[code] };
}
