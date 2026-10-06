import { contextBudget } from '../../agent/context/budget.js';
import { readFileSync } from 'node:fs';

export interface ModelConfig {
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  thinking: 'disabled' | null;
  temperature: number;
  maxOutputTokens: number;
  contextTokens: number;
  protocolTokens?: number;
  modelTimeoutMs: number;
  /** Optional only for explicit low-level fixture configs; required by the JSON loader. */
  tokenizer?: { profile: string; directory: string };
}

/** Read once at startup. Secrets belong to the named environment variable, never JSON. */
export function loadModelConfig(path = 'config/agent-model.json'): ModelConfig {
  const value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as ModelConfig;
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid model configuration');
  }
  const allowed = [
    'baseUrl',
    'model',
    'apiKeyEnv',
    'thinking',
    'temperature',
    'maxOutputTokens',
    'contextTokens',
    'protocolTokens',
    'modelTimeoutMs',
    'tokenizer',
  ];
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error('Unknown model configuration field');
  }
  const tokenizer = value.tokenizer;
  if (
    !tokenizer ||
    typeof tokenizer !== 'object' ||
    Array.isArray(tokenizer) ||
    tokenizer.profile !== 'deepseek-v41-text' ||
    typeof tokenizer.directory !== 'string' ||
    !tokenizer.directory.trim() ||
    Object.keys(tokenizer).some((key) => !['profile', 'directory'].includes(key))
  ) {
    throw new Error('Invalid tokenizer configuration');
  }
  Object.freeze(tokenizer);
  for (const key of ['baseUrl', 'model', 'apiKeyEnv'] as const) {
    if (typeof value[key] !== 'string' || !value[key].trim()) {
      throw new Error('Missing model configuration: ' + key);
    }
  }
  const url = new URL(value.baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Model baseUrl must be a clean HTTPS URL');
  }
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.apiKeyEnv) ||
    (value.thinking !== null && value.thinking !== 'disabled')
  ) {
    throw new Error('Invalid model key environment name or thinking mode');
  }
  for (const key of ['maxOutputTokens', 'contextTokens', 'modelTimeoutMs'] as const) {
    if (!Number.isSafeInteger(value[key]) || value[key] <= 0) {
      throw new Error('Invalid model configuration: ' + key);
    }
  }
  if (!Number.isFinite(value.temperature) || value.temperature < 0 || value.temperature > 2) {
    throw new Error('Invalid temperature or context budget');
  }
  if (
    value.protocolTokens !== undefined &&
    (!Number.isSafeInteger(value.protocolTokens) || value.protocolTokens < 0)
  ) {
    throw new Error('Invalid model configuration: protocolTokens');
  }
  contextBudget({
    totalTokens: value.contextTokens,
    outputTokens: value.maxOutputTokens,
    ...(value.protocolTokens === undefined ? {} : { protocolTokens: value.protocolTokens }),
  });
  return Object.freeze(value);
}
