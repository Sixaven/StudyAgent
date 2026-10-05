import { isRequestId } from '../../../application/chat/services/acceptance.js';
import type { ResetInput } from '../../../application/debug/contracts/reset.js';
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

export function resetInput(value: unknown): ResetInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DebugError(400, 'invalid_input', '需要重置请求正文。');
  }
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !['requestId', 'expectedChatId'].includes(key)) ||
    !isRequestId(input.requestId) ||
    typeof input.expectedChatId !== 'string' ||
    !input.expectedChatId.trim()
  ) {
    throw new DebugError(400, 'invalid_input', '需要 UUID requestId 和非空 expectedChatId。');
  }
  return { requestId: input.requestId, expectedChatId: input.expectedChatId };
}
export function receiptId(value: string): string {
  if (!isRequestId(value)) {
    throw new DebugError(400, 'invalid_input', 'requestId 必须是 UUID。');
  }
  return value;
}
