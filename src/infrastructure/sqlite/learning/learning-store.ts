import type { SQLInputValue } from 'node:sqlite';
import {
  BusinessError,
  type PageRequest,
  type UserTopicScope,
} from '../../../business/shared/contracts.js';
import type {
  LearningStore,
  LearningTransaction,
  OperationRecord,
  OperationScope,
} from '../../../business/learning/ports/learning-store.js';
import type {
  CompletionResult,
  LearningSession,
  LearningStep,
  MasteryChange,
  ReviewHistory,
  ReviewTask,
  TopicMastery,
} from '../../../business/learning/domain/models.js';
import type { SqliteDatabase } from '../connection/database.js';

export function storageError(error: unknown): never {
  if (error instanceof BusinessError) {
    throw error;
  }

  const code =
    typeof error === 'object' && error !== null && 'errcode' in error
      ? Number(error.errcode) & 255
      : 0;

  if (code === 19) {
    throw new BusinessError('conflict', 'Stored state conflicts with this operation');
  }

  throw new BusinessError('unavailable', 'Learning storage is unavailable');
}

export function validatePage(page: PageRequest): void {
  if (
    !Number.isInteger(page.limit) ||
    page.limit < 1 ||
    page.limit > 100 ||
    (page.afterId !== undefined && typeof page.afterId !== 'string')
  ) {
    throw new BusinessError('invalid_input', 'Page limit must be 1..100');
  }
}

export class SqliteLearningAccess implements LearningTransaction {
  constructor(protected readonly database: SqliteDatabase) {}

  protected one<T>(sql: string, ...params: SQLInputValue[]): T | null {
    try {
      const row = this.database.connection.prepare(sql).get(...params);

      return row ? (JSON.parse(String(row['data'])) as T) : null;
    } catch (error) {
      return storageError(error);
    }
  }

  protected many<T>(sql: string, ...params: SQLInputValue[]): readonly T[] {
    try {
      return this.database.connection
        .prepare(sql)
        .all(...params)
        .map((row) => JSON.parse(String(row['data'])) as T);
    } catch (error) {
      return storageError(error);
    }
  }

  protected write(sql: string, ...params: SQLInputValue[]): number {
    try {
      return Number(this.database.connection.prepare(sql).run(...params).changes);
    } catch (error) {
      return storageError(error);
    }
  }

  getSession(user: string, id: string): LearningSession | null {
    return this.one('SELECT data FROM learning_sessions WHERE user_id=? AND id=?', user, id);
  }

  getStep(user: string, session: string, id: string): LearningStep | null {
    return this.one(
      'SELECT data FROM learning_steps WHERE user_id=? AND session_id=? AND id=?',
      user,
      session,
      id,
    );
  }

  listSteps(user: string, session: string): readonly LearningStep[] {
    return this.many(
      'SELECT data FROM learning_steps WHERE user_id=? AND session_id=? ORDER BY sequence',
      user,
      session,
    );
  }

  listSessions(scope: UserTopicScope, page: PageRequest): readonly LearningSession[] {
    validatePage(page);

    return this.many(
      'SELECT data FROM learning_sessions WHERE user_id=? AND topic_id=? AND id>? ORDER BY id LIMIT ?',
      scope.userId,
      scope.topicId,
      page.afterId ?? '',
      page.limit,
    );
  }

  hasCompletedSession(scope: UserTopicScope): boolean {
    return (
      this.one<LearningSession>(
        "SELECT data FROM learning_sessions WHERE user_id=? AND topic_id=? AND status='completed' LIMIT 1",
        scope.userId,
        scope.topicId,
      ) !== null
    );
  }

  getMastery(scope: UserTopicScope): TopicMastery | null {
    return this.one(
      'SELECT data FROM topic_mastery WHERE user_id=? AND topic_id=?',
      scope.userId,
      scope.topicId,
    );
  }

  getReviewTask(user: string, id: string): ReviewTask | null {
    return this.one('SELECT data FROM review_tasks WHERE user_id=? AND id=?', user, id);
  }

  getPendingReview(scope: UserTopicScope): ReviewTask | null {
    return this.one(
      "SELECT data FROM review_tasks WHERE user_id=? AND topic_id=? AND status='pending'",
      scope.userId,
      scope.topicId,
    );
  }

  listPendingReviews(user: string, page: PageRequest): readonly ReviewTask[] {
    validatePage(page);

    return this.many(
      "SELECT data FROM review_tasks WHERE user_id=? AND status='pending' AND id>? ORDER BY id LIMIT ?",
      user,
      page.afterId ?? '',
      page.limit,
    );
  }

  listReviewHistory(scope: UserTopicScope, page: PageRequest): readonly ReviewHistory[] {
    validatePage(page);

    return this.many(
      'SELECT data FROM review_history WHERE user_id=? AND topic_id=? AND id>? ORDER BY id LIMIT ?',
      scope.userId,
      scope.topicId,
      page.afterId ?? '',
      page.limit,
    );
  }

  getReviewTermination(user: string, task: string): ReviewHistory | null {
    return this.one('SELECT data FROM review_history WHERE user_id=? AND task_id=?', user, task);
  }

  listMasteryChanges(scope: UserTopicScope, page: PageRequest): readonly MasteryChange[] {
    validatePage(page);

    return this.many(
      'SELECT data FROM mastery_changes WHERE user_id=? AND topic_id=? AND id>? ORDER BY id LIMIT ?',
      scope.userId,
      scope.topicId,
      page.afterId ?? '',
      page.limit,
    );
  }

  getCompletion(user: string, session: string): CompletionResult | null {
    return this.one(
      'SELECT data FROM completion_results WHERE user_id=? AND session_id=?',
      user,
      session,
    );
  }

  getOperation(scope: OperationScope): OperationRecord | null {
    try {
      const row = this.database.connection
        .prepare(
          'SELECT input_fingerprint,result FROM learning_operations WHERE user_id=? AND resource_id=? AND action=? AND operation_id=?',
        )
        .get(scope.userId, scope.resourceId, scope.action, scope.operationId);

      return row
        ? {
            scope,
            inputFingerprint: String(row['input_fingerprint']),
            result: JSON.parse(String(row['result'])),
          }
        : null;
    } catch (error) {
      return storageError(error);
    }
  }

  getStateVersion(scope: UserTopicScope): number {
    try {
      return Number(
        this.database.connection
          .prepare('SELECT version FROM learning_state_versions WHERE user_id=? AND topic_id=?')
          .get(scope.userId, scope.topicId)?.['version'] ?? 0,
      );
    } catch (error) {
      return storageError(error);
    }
  }

  insertSession(session: LearningSession): void {
    this.write('INSERT INTO learning_sessions(data) VALUES(?)', JSON.stringify(session));
  }

  replaceSession(session: LearningSession, expected: number): boolean {
    return (
      this.write(
        "UPDATE learning_sessions SET data=? WHERE user_id=? AND id=? AND version=? AND status<>'completed'",
        JSON.stringify(session),
        session.userId,
        session.id,
        expected,
      ) === 1
    );
  }

  insertStep(user: string, step: LearningStep): void {
    this.write('INSERT INTO learning_steps(data,user_id) VALUES(?,?)', JSON.stringify(step), user);
  }

  replaceUnansweredStep(user: string, step: LearningStep): boolean {
    return (
      this.write(
        "UPDATE learning_steps SET data=? WHERE user_id=? AND session_id=? AND id=? AND status='awaiting_answer'",
        JSON.stringify(step),
        user,
        step.sessionId,
        step.id,
      ) === 1
    );
  }

  setMastery(mastery: TopicMastery): void {
    this.write(
      'INSERT INTO topic_mastery(data) VALUES(?) ON CONFLICT(user_id,topic_id) DO UPDATE SET data=excluded.data',
      JSON.stringify(mastery),
    );
  }

  appendMasteryChange(masteryChange: MasteryChange): void {
    this.write('INSERT INTO mastery_changes(data) VALUES(?)', JSON.stringify(masteryChange));
  }

  insertReview(reviewTask: ReviewTask): void {
    this.write('INSERT INTO review_tasks(data) VALUES(?)', JSON.stringify(reviewTask));
  }

  replacePendingReview(reviewTask: ReviewTask): boolean {
    return (
      this.write(
        "UPDATE review_tasks SET data=? WHERE user_id=? AND id=? AND status='pending'",
        JSON.stringify(reviewTask),
        reviewTask.userId,
        reviewTask.id,
      ) === 1
    );
  }

  appendReviewHistory(reviewHistory: ReviewHistory): void {
    this.write('INSERT INTO review_history(data) VALUES(?)', JSON.stringify(reviewHistory));
  }

  saveCompletion(user: string, completionResult: CompletionResult): void {
    this.write(
      'INSERT INTO completion_results(data,user_id) VALUES(?,?)',
      JSON.stringify(completionResult),
      user,
    );
  }

  saveOperation(operationRecord: OperationRecord): void {
    this.write(
      'INSERT INTO learning_operations(user_id,resource_id,action,operation_id,input_fingerprint,result) VALUES(?,?,?,?,?,?)',
      operationRecord.scope.userId,
      operationRecord.scope.resourceId,
      operationRecord.scope.action,
      operationRecord.scope.operationId,
      operationRecord.inputFingerprint,
      JSON.stringify(operationRecord.result),
    );
  }

  incrementStateVersion(scope: UserTopicScope): number {
    this.write(
      'INSERT INTO learning_state_versions(user_id,topic_id,version) VALUES(?,?,1) ON CONFLICT(user_id,topic_id) DO UPDATE SET version=version+1',
      scope.userId,
      scope.topicId,
    );

    return this.getStateVersion(scope);
  }
}

export class SqliteLearningStore extends SqliteLearningAccess implements LearningStore {
  transaction<T>(
    work: (store: LearningTransaction) => T extends PromiseLike<unknown> ? never : T,
  ): T {
    try {
      return this.database.transaction(() => work(new SqliteLearningAccess(this.database)));
    } catch (error) {
      return storageError(error);
    }
  }
}
