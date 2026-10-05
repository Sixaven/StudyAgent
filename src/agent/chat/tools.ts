import type { ExternalTask } from '../../application/chat/contracts.js';
import type { ExecutionHooks } from '../../application/chat/services/execution.js';
import type { AgentBusinessPort } from '../learning/business-port.js';
import type { ChatBusiness } from './contracts.js';
import type { WriteAssociation } from '../streaming/write-association.js';
import { observeSafely } from '../streaming/contracts.js';

export function chatLearningBusiness(
  business: ChatBusiness,
  task: ExternalTask,
  hooks: ExecutionHooks,
  association?: WriteAssociation,
): AgentBusinessPort {
  const correlation = {
    chatId: task.chatId,
    requestId: task.requestId,
    taskId: task.taskId,
    acceptedUserMessageId: task.userMessageId,
  };
  return {
    ...business.learning,
    sessions: {
      ...business.learning.sessions,
      start(input) {
        const session = business.learning.sessions.start(input);
        hooks.session(session.id);
        return session;
      },
    },
    steps: {
      append(input) {
        hooks.progress('saving');
        const saved = business.writes.appendStep({ ...input, ...correlation });
        if (association) {
          association.stepSaved(
            {
              operationId: input.operationId,
              sessionId: input.sessionId,
              stepId: saved.step.id,
              kind: 'step',
            },
            saved.messages,
          );
        } else {
          observeSafely(() => hooks.saved());
        }
        return saved.step;
      },
      submit(input) {
        hooks.progress('saving');
        const { answer: _answer, ...target } = input;
        const saved = business.writes.submitEvaluation({ ...target, ...correlation });
        if (association) {
          association.stepSaved(
            {
              operationId: input.operationId,
              sessionId: input.sessionId,
              stepId: saved.step.id,
              kind: 'evaluation',
            },
            saved.messages,
          );
        } else {
          observeSafely(() => hooks.saved());
        }
        return saved.step;
      },
    },
  };
}
