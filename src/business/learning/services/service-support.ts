import {
  BusinessError,
  utcTimestamp,
  type Clock,
  type IdGenerator,
  type JsonValue,
} from '../../shared/contracts.js';
import type {
  LearningStore,
  LearningTransaction,
  OperationScope,
} from '../ports/learning-store.js';
import type { LearningSession, SessionStatus } from '../domain/models.js';

export interface LearningDependencies {
  store: LearningStore;
  clock: Clock;
  ids: IdGenerator;
}

export function requireText(value: string, field: string): void {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BusinessError('invalid_input', `${field} must not be empty`);
  }
}

export function requireSession(
  transaction: LearningTransaction,
  userId: string,
  sessionId: string,
): LearningSession {
  requireText(userId, 'userId');
  requireText(sessionId, 'sessionId');

  const s = transaction.getSession(userId, sessionId);

  if (!s) {
    throw new BusinessError('not_found', 'Learning session not found');
  }

  return s;
}

export function updateSession(
  transaction: LearningTransaction,
  session: LearningSession,
  status: SessionStatus,
): LearningSession {
  const next = {
    ...session,
    status,
    version: session.version + 1,
  };

  if (!transaction.replaceSession(next, session.version)) {
    throw new BusinessError('conflict', 'Session changed');
  }

  transaction.incrementStateVersion(session);

  return next;
}

/** Stable JSON input identity, independent of object property order. Stored locally, never logged. */
export function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }

  if (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const object = value as Record<string, unknown>;

    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`;
  }

  throw new BusinessError('invalid_input', 'Operation input must be JSON data');
}

export function executeOperation<T>(
  store: LearningStore,
  scope: OperationScope,
  input: unknown,
  work: (transaction: LearningTransaction) => T,
): T {
  return store.transaction<T>(
    (transaction) =>
      executeOperationInTransaction(
        transaction,
        scope,
        input,
        work,
      ) as T extends PromiseLike<unknown> ? never : T,
  );
}

export function executeOperationInTransaction<T>(
  transaction: LearningTransaction,
  scope: OperationScope,
  input: unknown,
  work: (transaction: LearningTransaction) => T,
): T {
  for (const [key, value] of Object.entries(scope)) {
    requireText(value, key);
  }

  const inputFingerprint = canonical(input);

  const saved = transaction.getOperation(scope);

  if (saved) {
    if (saved.inputFingerprint !== inputFingerprint) {
      throw new BusinessError('conflict', 'Operation ID was used with different input');
    }

    return saved.result as T;
  }

  const result = work(transaction);

  transaction.saveOperation({
    scope,
    inputFingerprint,
    result: JSON.parse(JSON.stringify(result)) as JsonValue,
  });

  return result;
}

export function now(dependencies: LearningDependencies) {
  return utcTimestamp(dependencies.clock.now());
}
