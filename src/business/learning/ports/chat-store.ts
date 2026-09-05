import type {
  ArtifactKey,
  ArtifactLink,
  Chat,
  ChatMessage,
  ChatScope,
  MessageLink,
} from '../domain/chat.js';

/** Access bound to a synchronous unit of work, never a standalone autocommit writer. */
export interface ChatTransaction {
  getChat(userId: string): Chat | null;
  insertChat(chat: Chat): void;
  getMessage(scope: ChatScope, messageId: string): ChatMessage | null;
  getBySource(scope: ChatScope, sourceKey: string): ChatMessage | null;
  bindSource(scope: ChatScope, messageId: string, sourceKey: string): void;
  insertMessage(
    scope: ChatScope,
    message: Omit<ChatMessage, 'sequence'>,
    sourceKey: string | null,
  ): ChatMessage;
  listMessages(scope: ChatScope, before: number, limit: number): readonly ChatMessage[];
  getLinks(scope: ChatScope, messageId: string): readonly MessageLink[];
  insertLink(scope: ChatScope, link: MessageLink): void;
  insertArtifact(scope: ChatScope, link: ArtifactLink): void;
  getArtifacts(scope: ChatScope, key: ArtifactKey): readonly ArtifactLink[];
  getOperation(scope: ChatScope, key: string): { fingerprint: string; result: unknown } | null;
  saveOperation(scope: ChatScope, key: string, fingerprint: string, result: unknown): void;
}
