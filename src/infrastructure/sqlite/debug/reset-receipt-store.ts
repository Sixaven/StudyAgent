import { createHash } from 'node:crypto';
import type { ResetCompleted, ResetInput } from '../../../application/debug/contracts/reset.js';
import { DebugError } from '../../../application/debug/contracts/reset.js';
import type { SqliteDatabase } from '../connection/database.js';
export class SqliteResetReceiptStore {
  constructor(private readonly database: SqliteDatabase) {}
  get(userId: string, requestId: string): ResetCompleted | null {
    const row = this.database.connection
      .prepare('SELECT data FROM debug_reset_receipts WHERE user_id=? AND request_id=?')
      .get(userId, requestId);
    return row ? (JSON.parse(String(row['data'])) as ResetCompleted) : null;
  }
  save(userId: string, input: ResetInput, receipt: ResetCompleted): void {
    const previous = this.get(userId, input.requestId);
    if (previous) {
      if (previous.previousChatId !== input.expectedChatId) {
        throw new DebugError(409, 'request_conflict', '重置请求正文与已保存请求不一致。');
      }
      return;
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    this.database.connection
      .prepare(
        'INSERT INTO debug_reset_receipts (user_id,request_id,fingerprint,previous_chat_id,chat_id,completed_at,data) VALUES (?,?,?,?,?,?,?)',
      )
      .run(
        userId,
        input.requestId,
        fingerprint,
        receipt.previousChatId,
        receipt.chatId,
        receipt.completedAt,
        JSON.stringify(receipt),
      );
  }
}
