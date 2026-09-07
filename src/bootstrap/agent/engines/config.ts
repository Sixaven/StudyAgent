import { readFileSync } from 'node:fs';
import type { EngineName } from '../../../agent/engines/contracts.js';

export function loadRuntimeConfig(path = 'config/agent-runtime.json'): { engine: EngineName } {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !('engine' in value) ||
    (value.engine !== 'manual' && value.engine !== 'langchain')
  ) {
    throw new Error('Runtime configuration must contain only engine: manual or langchain');
  }
  return Object.freeze({ engine: value.engine });
}
