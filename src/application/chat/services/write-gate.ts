import { ChatApiError } from '../contracts.js';
export class ChatWriteGate {
  private resetting = false;
  private closing = false;
  assertWritable(): void {
    if (this.closing) {
      throw new ChatApiError(503, 'unavailable', '服务正在关闭。');
    }
    if (this.resetting) {
      throw new ChatApiError(409, 'reset_in_progress', '正在重置学习数据。');
    }
  }
  block(): void {
    this.assertWritable();
    this.resetting = true;
  }
  release(): void {
    this.resetting = false;
  }
  close(): void {
    this.closing = true;
  }
}
