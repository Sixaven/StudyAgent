import { ChatApiError } from '../../chat/contracts.js';
export class DebugError extends ChatApiError {}
export interface ResetInput {
  requestId: string;
  expectedChatId: string;
}
export interface ResetCompleted {
  requestId: string;
  status: 'completed';
  previousChatId: string;
  chatId: string;
  completedAt: string;
}
export interface ResetRunning extends ResetInput {
  status: 'running';
  phase: 'stopping' | 'clearing';
}
