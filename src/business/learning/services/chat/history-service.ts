import { BusinessError } from '../../../shared/contracts.js';
import type { ArtifactKey, ChatScope, MessagePage } from '../../domain/chat.js';
import type { LearningWork } from '../../ports/learning-unit-of-work.js';
import { MessageService, validateArtifactKey } from './message-service.js';

export class ChatHistoryService {
  constructor(private readonly messages: MessageService) {}

  getMessages(input: ChatScope & { beforeSequence?: number; limit?: number }): MessagePage {
    return this.messages.unit.run((work) => this.getMessagesInTransaction(work, input));
  }

  getMessagesInTransaction(
    work: LearningWork,
    input: ChatScope & { beforeSequence?: number; limit?: number },
  ): MessagePage {
    const chat = this.messages.requireChat(work, input);
    const limit = input.limit ?? 50;
    const before = input.beforeSequence ?? Number.MAX_SAFE_INTEGER;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(before) ||
      before < 1
    ) {
      throw new BusinessError('invalid_input', 'Invalid message page');
    }
    const rows = work.chat.listMessages(input, before, limit + 1);
    const page = rows.slice(0, limit).reverse();
    return {
      messages: page,
      links: page.flatMap((message) => work.chat.getLinks(input, message.id)),
      nextBeforeSequence: rows.length > limit ? page[0]!.sequence : null,
      chatVersion: chat.version,
    };
  }

  getArtifacts(input: ChatScope & { key: ArtifactKey }) {
    return this.messages.unit.run((work) => this.getArtifactsInTransaction(work, input));
  }

  getArtifactsInTransaction(work: LearningWork, input: ChatScope & { key: ArtifactKey }) {
    const chat = this.messages.requireChat(work, input);
    validateArtifactKey(input.key);
    const artifacts = work.chat.getArtifacts(input, input.key);
    const messages = artifacts
      .map((artifact) => this.messages.requireMessage(work, input, artifact.messageId))
      .sort((left, right) => left.sequence - right.sequence);
    return {
      messages,
      artifacts,
      links: messages.flatMap((message) => work.chat.getLinks(input, message.id)),
      chatVersion: chat.version,
    };
  }
}
