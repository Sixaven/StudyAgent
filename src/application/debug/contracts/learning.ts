export interface DebugLearningContext {
  chatId: string;
  checkedAt: string;
  scope: { topicId: string; sessionId: string } | null;
  stateVersion: number | null;
  learning: {
    session: {
      sessionId: string;
      topicId: string;
      topicName: string;
      status: 'in_progress' | 'awaiting_answer' | 'interrupted' | 'failed' | 'completed';
      availableMinutes: number;
      goal: string;
    };
    currentStep: {
      stepId: string;
      sequence: number;
      kind: 'explanation' | 'question' | 'practice' | 'feedback' | 'summary';
      status: 'awaiting_answer' | 'completed';
      content: string;
      hasEvaluation: boolean;
    } | null;
    mastery: { level: number; lastLearnedAt: string | null; updatedAt: string } | null;
    pendingReview: {
      reviewTaskId: string;
      dueAt: string;
      reason: string;
      status: 'pending';
    } | null;
    truncated: boolean;
  } | null;
}
