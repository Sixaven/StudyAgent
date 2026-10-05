import { DebugError } from '../../../application/debug/contracts/reset.js';

export function rejectQuery(url: URL, allowed: string[] = []): void {
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) {
      throw new DebugError(400, 'invalid_input', '查询参数无效。');
    }
  }
}

export function pageInteger(url: URL, key: string, fallback: number, maximum: number): number {
  const raw = url.searchParams.get(key);
  if (raw === null) {
    return fallback;
  }
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < (key === 'limit' ? 1 : 0) ||
    value > maximum
  ) {
    throw new DebugError(400, 'invalid_input', '分页整数无效。');
  }
  return value;
}
