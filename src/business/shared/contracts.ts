/** Canonical UTC ISO timestamp with millisecond precision. */
export type UtcTimestamp = string & {
  readonly __utc: unique symbol;
};

export function utcTimestamp(value: string): UtcTimestamp {
  const date = new Date(value);

  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) {
    throw new BusinessError('invalid_input', 'Expected canonical UTC timestamp');
  }

  return value as UtcTimestamp;
}

export interface Clock {
  now(): UtcTimestamp;
}

export interface IdGenerator {
  next(): string;
}

export type BusinessErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'conflict'
  | 'not_allowed'
  | 'unavailable'
  | 'internal_error';

export class BusinessError extends Error {
  constructor(
    public readonly code: BusinessErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BusinessError';
  }
}

export interface UserTopicScope {
  readonly userId: string;
  readonly topicId: string;
}

export interface PageRequest {
  readonly limit: number;
  readonly afterId?: string;
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | {
      readonly [key: string]: JsonValue;
    };
