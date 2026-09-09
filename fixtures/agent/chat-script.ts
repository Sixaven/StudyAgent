import type { Model } from '../../src/agent/contracts.js';
import { createLearningScript } from './scenarios.js';

/** Explicit protocol fixture, not a natural-language model. */
export function createChatScript(): Model {
  const learning = createLearningScript();
  return async (context, signal) => {
    if (context.system.startsWith('CHAT_ROUTER')) {
      const message = context.messages[0];
      const data = JSON.parse(message?.role === 'user' ? message.text : '{}') as { text: string };
      let action = 'clarify';
      let topic: string | null = null;
      if (data.text === '学习 Agent') {
        action = 'start';
        topic = 'Agent';
      } else if (data.text === '继续') {
        action = 'continue';
      } else if (data.text.startsWith('回答：')) {
        action = 'submit_answer';
      } else if (data.text.startsWith('追问：')) {
        action = 'follow_up';
      } else if (data.text.startsWith('切换：')) {
        action = 'switch_topic';
        topic = data.text.slice(3);
      }
      return {
        kind: 'final',
        text: JSON.stringify({
          action,
          topic,
          availableMinutes: null,
          goal: null,
          ...(action === 'follow_up' ? { followUpQuery: data.text.slice(3) } : {}),
        }),
      };
    }
    if (context.system.startsWith('CHAT_FOLLOW_UP')) {
      return {
        kind: 'final',
        text: '脚本模型示例：Runtime 执行经过校验的工具调用，业务服务保存学习事实。',
      };
    }
    return learning(context, signal);
  };
}
