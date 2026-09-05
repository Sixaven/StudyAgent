import type { JsonValue } from '../../business/shared/contracts.js';
import { ToolInputError } from './tool-errors.js';

export function objectInput(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolInputError(
      '参数必须是 JSON 对象。',
      '$',
      '提交包含工具所需字段的对象，不要传字符串、数组或 null。',
    );
  }
  if (Object.keys(input).some((key) => !keys.includes(key))) {
    throw new ToolInputError(
      '参数包含未声明的字段。',
      '$',
      '仅保留这些字段：' + keys.join(', ') + '。',
    );
  }
  return input as Record<string, unknown>;
}
export function textInput(value: unknown, maximum = 12000, field = 'content'): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new ToolInputError(
      field + ' 必须是非空字符串，最多 ' + maximum + ' 个字符。',
      field,
      '填写非空文本；过长时缩短内容，不要传 null 或其他类型。',
    );
  }
  return value;
}
export function integerInput(
  value: unknown,
  minimum: number,
  maximum: number,
  field = 'count',
): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new ToolInputError(
      field + ' 必须是 ' + minimum + '–' + maximum + ' 的整数。',
      field,
      '改为范围内的整数；可选字段也可以省略以使用工具说明中的默认值。',
    );
  }
  return value as number;
}
export function jsonData(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
export function objectSchema(properties: Record<string, JsonValue>, required: string[]): JsonValue {
  return { type: 'object', properties, required, additionalProperties: false };
}
export function canonicalInput(value: JsonValue): string {
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalInput).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => JSON.stringify(key) + ':' + canonicalInput(child))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
