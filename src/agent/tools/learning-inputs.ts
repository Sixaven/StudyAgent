import { BusinessError, type JsonValue } from '../../business/shared/contracts.js';

export function objectInput(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BusinessError('invalid_input', 'Expected object');
  }
  if (Object.keys(input).some((key) => !keys.includes(key))) {
    throw new BusinessError('invalid_input', 'Unexpected parameter');
  }
  return input as Record<string, unknown>;
}
export function textInput(value: unknown, maximum = 12000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new BusinessError('invalid_input', 'Expected bounded text');
  }
  return value;
}
export function integerInput(value: unknown, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new BusinessError('invalid_input', 'Expected bounded integer');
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
