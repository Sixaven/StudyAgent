import type { AgentBusinessPort } from '../learning/business-port.js';
import type { MessageService } from '../../business/learning/services/chat/message-service.js';
import type { LearningMessageService } from '../../business/learning/services/chat/learning-message-service.js';
import type { ChatHistoryService } from '../../business/learning/services/chat/history-service.js';

/** Only trusted code receives these capabilities; models receive descriptions/data. */
export interface ChatBusiness {
  learning: AgentBusinessPort;
  messages: Pick<MessageService, 'appendAssistant' | 'linkArtifacts'> &
    Pick<ChatHistoryService, 'getMessages' | 'getArtifacts'>;
  writes: Pick<LearningMessageService, 'appendStep' | 'submitEvaluation'>;
}
