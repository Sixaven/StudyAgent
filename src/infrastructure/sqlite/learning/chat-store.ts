import type { SQLInputValue } from 'node:sqlite';
import { BusinessError } from '../../../business/shared/contracts.js';
import type {
  ArtifactKey,
  ArtifactLink,
  Chat,
  ChatMessage,
  ChatScope,
  MessageLink,
} from '../../../business/learning/domain/chat.js';
import type { ChatTransaction } from '../../../business/learning/ports/chat-store.js';
import { canonical } from '../../../business/learning/services/service-support.js';
import type { SqliteDatabase } from '../connection/database.js';
import { storageError } from './learning-store.js';

export class SqliteChatAccess implements ChatTransaction {
  constructor(private readonly database: SqliteDatabase) {}

  private rows(sql: string, ...params: SQLInputValue[]) {
    try {
      return this.database.connection.prepare(sql).all(...params);
    } catch (error) {
      return storageError(error);
    }
  }

  private write(sql: string, ...params: SQLInputValue[]): number {
    try {
      return Number(this.database.connection.prepare(sql).run(...params).changes);
    } catch (error) {
      return storageError(error);
    }
  }

  private bump(scope: ChatScope): void {
    this.write(
      'UPDATE chats SET version=version+1 WHERE user_id=? AND id=?',
      scope.userId,
      scope.chatId,
    );
  }

  getChat(userId: string): Chat | null {
    const row = this.rows('SELECT * FROM chats WHERE user_id=?', userId)[0];
    if (!row) {
      return null;
    }
    return {
      id: String(row['id']),
      userId,
      nextSequence: Number(row['next_sequence']),
      version: Number(row['version']),
    };
  }

  insertChat(chat: Chat): void {
    this.write('INSERT INTO chats(id,user_id) VALUES(?,?)', chat.id, chat.userId);
  }

  getMessage(scope: ChatScope, messageId: string): ChatMessage | null {
    const row = this.rows(
      'SELECT data FROM chat_messages WHERE user_id=? AND chat_id=? AND id=?',
      scope.userId,
      scope.chatId,
      messageId,
    )[0];
    return row ? (JSON.parse(String(row['data'])) as ChatMessage) : null;
  }

  getBySource(scope: ChatScope, sourceKey: string): ChatMessage | null {
    const row = this.rows(
      'SELECT data FROM chat_messages WHERE user_id=? AND chat_id=? AND source_key=?',
      scope.userId,
      scope.chatId,
      sourceKey,
    )[0];
    return row ? (JSON.parse(String(row['data'])) as ChatMessage) : null;
  }

  insertMessage(
    scope: ChatScope,
    message: Omit<ChatMessage, 'sequence'>,
    sourceKey: string | null,
  ): ChatMessage {
    const chat = this.getChat(scope.userId);
    if (!chat || chat.id !== scope.chatId || message.chatId !== chat.id) {
      throw new BusinessError('not_found', 'Chat not found');
    }
    const saved = { ...message, sequence: chat.nextSequence };
    this.write(
      'UPDATE chats SET next_sequence=next_sequence+1,version=version+1 WHERE user_id=? AND id=?',
      scope.userId,
      chat.id,
    );
    this.write(
      'INSERT INTO chat_messages(user_id,data,source_key) VALUES(?,?,?)',
      scope.userId,
      JSON.stringify(saved),
      sourceKey,
    );
    return saved;
  }

  bindSource(scope: ChatScope, messageId: string, sourceKey: string): void {
    const count = this.write(
      'UPDATE chat_messages SET source_key=? WHERE user_id=? AND chat_id=? AND id=? AND (source_key IS NULL OR source_key=?)',
      sourceKey,
      scope.userId,
      scope.chatId,
      messageId,
      sourceKey,
    );
    if (count !== 1) {
      throw new BusinessError('conflict', 'Message is already bound to another learning fact');
    }
  }

  listMessages(scope: ChatScope, before: number, limit: number): readonly ChatMessage[] {
    return this.rows(
      'SELECT data FROM chat_messages WHERE user_id=? AND chat_id=? AND sequence<? ORDER BY sequence DESC LIMIT ?',
      scope.userId,
      scope.chatId,
      before,
      limit,
    ).map((row) => JSON.parse(String(row['data'])) as ChatMessage);
  }

  getLinks(scope: ChatScope, messageId: string): readonly MessageLink[] {
    return this.rows(
      'SELECT * FROM chat_message_links WHERE user_id=? AND chat_id=? AND message_id=? ORDER BY session_id,step_id,kind',
      scope.userId,
      scope.chatId,
      messageId,
    ).map((row) => ({
      messageId,
      sessionId: String(row['session_id']),
      stepId: row['step_id'] === null ? null : String(row['step_id']),
      kind: row['kind'] as MessageLink['kind'],
    }));
  }

  insertLink(scope: ChatScope, link: MessageLink): void {
    // The step FK alone does not establish that a step belongs to this user/session.
    if (
      link.stepId !== null &&
      !this.rows(
        'SELECT id FROM learning_steps WHERE user_id=? AND session_id=? AND id=?',
        scope.userId,
        link.sessionId,
        link.stepId,
      )[0]
    ) {
      throw new BusinessError('not_found', 'Learning step not found');
    }
    const existing = this.getLinks(scope, link.messageId).some(
      (saved) => canonical(saved) === canonical(link),
    );
    if (existing) {
      return;
    }
    this.write(
      'INSERT INTO chat_message_links(user_id,chat_id,message_id,session_id,step_id,kind) VALUES(?,?,?,?,?,?)',
      scope.userId,
      scope.chatId,
      link.messageId,
      link.sessionId,
      link.stepId,
      link.kind,
    );
    this.bump(scope);
  }

  insertArtifact(scope: ChatScope, link: ArtifactLink): void {
    const count = this.write(
      'INSERT INTO chat_artifact_links(user_id,chat_id,artifact_key,message_id,usage) VALUES(?,?,?,?,?) ON CONFLICT(user_id,chat_id,artifact_key,message_id) DO NOTHING',
      scope.userId,
      scope.chatId,
      canonical(link.key),
      link.messageId,
      link.usage,
    );
    if (count > 0) {
      this.bump(scope);
    }
  }

  getArtifacts(scope: ChatScope, key: ArtifactKey): readonly ArtifactLink[] {
    return this.rows(
      'SELECT message_id,usage FROM chat_artifact_links WHERE user_id=? AND chat_id=? AND artifact_key=? ORDER BY message_id',
      scope.userId,
      scope.chatId,
      canonical(key),
    ).map((row) => ({
      key,
      messageId: String(row['message_id']),
      usage: row['usage'] as ArtifactLink['usage'],
    }));
  }

  getOperation(scope: ChatScope, key: string): { fingerprint: string; result: unknown } | null {
    const row = this.rows(
      'SELECT fingerprint,result FROM chat_operations WHERE user_id=? AND chat_id=? AND operation_key=?',
      scope.userId,
      scope.chatId,
      key,
    )[0];
    return row
      ? { fingerprint: String(row['fingerprint']), result: JSON.parse(String(row['result'])) }
      : null;
  }

  saveOperation(scope: ChatScope, key: string, fingerprint: string, result: unknown): void {
    this.write(
      'INSERT INTO chat_operations(user_id,chat_id,operation_key,fingerprint,result) VALUES(?,?,?,?,?)',
      scope.userId,
      scope.chatId,
      key,
      fingerprint,
      JSON.stringify(result),
    );
  }
}
