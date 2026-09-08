import { BusinessError } from '../../../business/shared/contracts.js';
import type { AgentBusinessPort } from '../../learning/business-port.js';
import type { ChatRecovery } from '../../../application/chat/services/lifecycle.js';

export function createChatRecovery(business: AgentBusinessPort): ChatRecovery {
  return {
    canResume(task) {
      if (
        ['route_protocol_error', 'model_protocol_error', 'context_overflow'].includes(
          task.reason ?? '',
        )
      ) {
        return false;
      }
      const action = task.action;
      if (!action) {
        return false;
      }
      if (!action.sessionId) {
        // A start interrupted between its business commit and pointer commit is ambiguous.
        return action.action === 'follow_up' || action.action === 'clarify';
      }
      try {
        const snapshot = business.context.getSession(task.userId, action.sessionId);
        if (action.action === 'submit_answer') {
          return (
            !!action.stepId &&
            (!!business.context.getSubmission(task.userId, action.sessionId, action.stepId) ||
              snapshot.currentStep?.id === action.stepId)
          );
        }
        return true;
      } catch (error) {
        if (error instanceof BusinessError && error.code === 'not_found') {
          return false;
        }
        throw error;
      }
    },
    interrupt(task) {
      const action = task.action;
      if (!action?.sessionId || ['follow_up', 'clarify'].includes(action.action)) {
        return;
      }
      try {
        const snapshot = business.context.getSession(task.userId, action.sessionId);
        if (['in_progress', 'awaiting_answer'].includes(snapshot.session.status)) {
          business.sessions.interrupt({
            userId: task.userId,
            sessionId: action.sessionId,
            operationId: task.taskId + ':chat-interrupt',
          });
        }
      } catch (error) {
        if (!(error instanceof BusinessError) || error.code !== 'not_found') {
          throw error;
        }
      }
    },
  };
}
