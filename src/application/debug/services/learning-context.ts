import type { CurrentLearningReadPort } from '../ports/queries.js';
import type { DebugLearningContext } from '../contracts/learning.js';
export class DebugLearningContextService {
  constructor(private readonly port: CurrentLearningReadPort) {}
  read(): DebugLearningContext {
    const { chatId, snapshot, topicName } = this.port.read();
    const checkedAt = new Date().toISOString();
    if (!snapshot) {
      return { chatId, checkedAt, scope: null, stateVersion: null, learning: null };
    }
    let truncated = false;
    const summarize = (value: string) => {
      let bytes = 0;
      let result = '';
      for (const char of value) {
        const size = Buffer.byteLength(char, 'utf8');
        if (bytes + size > 4096) {
          truncated = true;
          break;
        }
        result += char;
        bytes += size;
      }
      return result;
    };
    const { session, currentStep, mastery, pendingReview } = snapshot;
    const learning: NonNullable<DebugLearningContext['learning']> = {
      session: {
        sessionId: session.id,
        topicId: session.topicId,
        topicName: topicName!,
        status: session.status,
        availableMinutes: session.availableMinutes,
        goal: summarize(session.goal),
      },
      currentStep: currentStep
        ? {
            stepId: currentStep.id,
            sequence: currentStep.sequence,
            kind: currentStep.kind,
            status: currentStep.status,
            content: summarize(currentStep.content),
            hasEvaluation: 'submission' in currentStep && currentStep.submission !== null,
          }
        : null,
      mastery: mastery
        ? {
            level: mastery.level,
            lastLearnedAt: mastery.lastLearnedAt,
            updatedAt: mastery.updatedAt,
          }
        : null,
      pendingReview: pendingReview
        ? {
            reviewTaskId: pendingReview.id,
            dueAt: pendingReview.dueAt,
            reason: summarize(pendingReview.reason),
            status: 'pending',
          }
        : null,
      truncated: false,
    };
    learning.truncated = truncated;
    return {
      chatId,
      checkedAt,
      scope: { topicId: session.topicId, sessionId: session.id },
      stateVersion: snapshot.stateVersion,
      learning,
    };
  }
}
