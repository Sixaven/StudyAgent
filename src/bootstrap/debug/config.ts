import { readFileSync } from 'node:fs';
export interface DebugConfig {
  enabled: boolean;
  maxTasksPerUser: number;
  maxEventsPerTask: number;
  maxBytesPerTask: number;
  maxEventPageBytes: number;
  maxModelPreviewBytes: number;
}
export function loadDebugConfig(path = 'config/debug.json'): DebugConfig {
  return validateDebugConfig(JSON.parse(readFileSync(path, 'utf8')));
}
export function validateDebugConfig(value: unknown): DebugConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid debug configuration');
  }
  const input = value as Record<string, unknown>;
  const keys = [
    'enabled',
    'maxTasksPerUser',
    'maxEventsPerTask',
    'maxBytesPerTask',
    'maxEventPageBytes',
    'maxModelPreviewBytes',
  ];
  if (
    Object.keys(input).some((key) => !keys.includes(key)) ||
    typeof input.enabled !== 'boolean' ||
    keys.slice(1).some((key) => !Number.isSafeInteger(input[key]) || (input[key] as number) <= 0)
  ) {
    throw new Error('Invalid debug configuration');
  }
  const config = input as unknown as DebugConfig;
  if (
    config.maxEventPageBytes < 4096 ||
    config.maxEventPageBytes > 131072 ||
    config.maxModelPreviewBytes > 65536 ||
    config.maxBytesPerTask < config.maxEventPageBytes ||
    config.maxModelPreviewBytes > config.maxBytesPerTask
  ) {
    throw new Error('Invalid debug capacity relationship');
  }
  return config;
}
