import { DebugError } from '../../../application/debug/contracts/reset.js';

export function rejectQuery(url: URL, allowed: string[] = []): void {
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) {
      throw new DebugError(400, 'invalid_input', '查询参数无效。');
    }
  }
}
