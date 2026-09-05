import type { Evidence } from '../../knowledge/domain/models.js';
import type { OperationScope } from '../ports/learning-store.js';

export interface ChatScope {
  userId: string;
  chatId: string;
}

export interface Chat {
  id: string;
  userId: string;
  nextSequence: number;
  version: number;
}

export type ArtifactKey =
  | { kind: 'request' | 'task'; id: string }
  | { kind: 'operation'; resourceId: string; action: string; operationId: string };

export interface MessageOrigin {
  kind: 'interaction' | 'legacy' | 'local';
  requestId: string | null;
  taskId: string | null;
  draftId: string | null;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  sequence: number;
  role: 'user' | 'assistant';
  format: 'plain' | 'markdown';
  content: string;
  createdAt: string;
  references: readonly Evidence[];
  origin: MessageOrigin;
}

export interface MessageLink {
  messageId: string;
  sessionId: string;
  stepId: string | null;
  kind: 'context' | 'step' | 'answer' | 'evaluation';
}

export interface ArtifactLink {
  key: ArtifactKey;
  messageId: string;
  usage: 'created' | 'referenced';
}

export interface MessagePage {
  messages: readonly ChatMessage[];
  links: readonly MessageLink[];
  nextBeforeSequence: number | null;
  chatVersion: number;
}

export function operationArtifact(scope: OperationScope): ArtifactKey {
  return {
    kind: 'operation',
    resourceId: scope.resourceId,
    action: scope.action,
    operationId: scope.operationId,
  };
}
