import type { LearningWork } from '../ports/learning-unit-of-work.js';
import { requireText } from './service-support.js';
/** Maintenance is intentionally excluded from learning tools. Data owners define cleanup. */
export class LearningResetService {
  clearInTransaction(work: LearningWork, userId: string): void {
    requireText(userId, 'userId');
    work.maintenance.clearChatUser(userId);
    work.maintenance.clearLearningUser(userId);
  }
}
