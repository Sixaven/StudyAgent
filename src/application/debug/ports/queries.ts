import type { DebugEnvironment } from '../contracts/environment.js';
import type { DebugLearningContext } from '../contracts/learning.js';
import type { DebugTaskSummary } from '../contracts/trace.js';
export interface DebugQueries {
  environment(): DebugEnvironment;
  currentLearning(): DebugLearningContext;
  task(taskId: string): DebugTaskSummary;
  latest(): { chatId: string; task: DebugTaskSummary | null };
}

export interface CurrentLearningReadPort {
  read(): {
    chatId: string;
    snapshot: ReturnType<
      import('../../../business/learning/services/context-service.js').ContextService['getSession']
    > | null;
    topicName: string | null;
  };
}
