import type { AgentBusinessPort } from '../learning/business-port.js';
import type { MessageService } from '../../business/learning/services/chat/message-service.js';
import type { LearningMessageService } from '../../business/learning/services/chat/learning-message-service.js';
import type { ChatHistoryService } from '../../business/learning/services/chat/history-service.js';
import type { ResolvedChatAction } from '../../application/chat/contracts.js';
import type { LearningSnapshot } from '../learning/business-port.js';

export interface RoutingContext {
  current: {
    topic: string | null;
    status: string;
    step: { kind: string; status: string; content: string; contentTruncated?: boolean } | null;
  } | null;
  pending: {
    action: string | null;
    reason: string;
    topic: string | null;
    availableMinutes: number | null;
    goal: string | null;
  } | null;
  history: { role: 'user' | 'assistant'; text: string }[];
  historyTruncated: boolean;
}

export function clarificationReply(
  action: ResolvedChatAction,
  snapshot: LearningSnapshot | null,
): string {
  switch (action.clarificationReason) {
    case 'missing_topic':
      return '你想学习哪个主题？请提供一个已有主题名称。';
    case 'topic_not_found':
      return `未找到已有主题“${action.topic}”，请核对主题名称或提供已有别名。`;
    case 'topic_ambiguous':
      return `“${action.topic}”对应多个主题，请提供更明确的主题名称。`;
    case 'action_conflict':
      if (!snapshot) {
        return '当前没有学习会话，请先说明想学习的主题以开始学习。';
      }
      if (snapshot.session.status === 'completed') {
        return '上次学习已完成，不能再提交答案。你可以查看原有内容，或说明主题开始新学习。';
      }
      if (snapshot.currentStep?.status === 'awaiting_answer') {
        return '当前还有待回答的题目。你可以回答、追问或继续查看原题；要开始其他学习，请明确说切换主题。';
      }
      if (['interrupted', 'failed'].includes(snapshot.session.status)) {
        return '当前学习尚未完成，你可以继续恢复学习，或明确说切换主题。';
      }
      return '当前学习正在进行。你可以继续学习；若要更换主题，请明确说切换主题。';
    default:
      if (action.pendingAction === 'follow_up') {
        return '你指的是哪个概念或哪段内容？请补充名称或原文，我再结合资料解释。';
      }
      return '你希望开始学习、继续学习、回答当前题目，还是追问解释？请具体说明。';
  }
}

/** Only trusted code receives these capabilities; models receive descriptions/data. */
export interface ChatBusiness {
  learning: AgentBusinessPort;
  messages: Pick<MessageService, 'appendAssistant' | 'linkArtifacts'> &
    Pick<ChatHistoryService, 'getMessages' | 'getArtifacts'>;
  writes: Pick<LearningMessageService, 'appendStep' | 'submitEvaluation'>;
}
