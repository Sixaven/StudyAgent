import { randomUUID } from 'node:crypto';
import { BusinessError, utcTimestamp } from '../../../src/business/shared/contracts.js';
import type {
  LearningSession,
  LearningStep,
  CompletionResult,
} from '../../../src/business/learning/index.js';
import type {
  AgentBusinessPort,
  LearningSnapshot,
} from '../../../src/agent/learning/business-port.js';
import { demoKnowledge } from '../../../fixtures/agent/scenarios.js';
import { canonicalInput, jsonData } from '../../../src/agent/tools/learning-inputs.js';

/** Minimal observable state, not an implementation of mastery policy or persistence. */
export function createLearningFake(): AgentBusinessPort {
  const sessions = new Map<string, LearningSession>();
  const steps = new Map<string, LearningStep[]>();
  const completions = new Map<string, CompletionResult>();
  const operations = new Map<string, { fingerprint: string; result: unknown }>();
  const versions = new Map<string, number>();
  const time = () => utcTimestamp(new Date().toISOString());
  function requireSession(userId: string, id: string): LearningSession {
    const session = sessions.get(id);
    if (!session || session.userId !== userId) {
      throw new BusinessError('not_found', 'Session not found');
    }
    return session;
  }
  function change(session: LearningSession, status = session.status): void {
    sessions.set(session.id, { ...session, status, version: session.version + 1 });
    versions.set(session.id, (versions.get(session.id) ?? 0) + 1);
  }
  function replay<T>(key: string, input: unknown, action: () => T): T {
    const fingerprint = canonicalInput(jsonData(input));
    const saved = operations.get(key);
    if (saved) {
      if (saved.fingerprint !== fingerprint) {
        throw new BusinessError('conflict', 'Changed replay input');
      }
      return structuredClone(saved.result) as T;
    }
    const result = action();
    operations.set(key, { fingerprint, result: structuredClone(result) });
    return structuredClone(result);
  }
  function getSession(userId: string, sessionId: string): LearningSnapshot {
    const session = requireSession(userId, sessionId);
    const savedSteps = steps.get(sessionId)!;
    return structuredClone({
      scope: { userId, topicId: session.topicId, sessionId },
      stateVersion: versions.get(sessionId) ?? 0,
      session,
      currentStep:
        savedSteps.find((step) => step.status === 'awaiting_answer') ?? savedSteps.at(-1) ?? null,
      nextSequence: savedSteps.length,
      mastery: null,
      pendingReview: null,
      completion: completions.get(sessionId) ?? null,
    });
  }
  const port: AgentBusinessPort = {
    topics: {
      get(id) {
        if (id !== 'agent') {
          throw new BusinessError('not_found', 'Unknown demo topic');
        }
        return { id: 'agent', name: 'Agent', aliases: ['智能体'], parentId: null };
      },
      list(input = {}) {
        const topic = { id: 'agent', name: 'Agent', aliases: ['智能体'], parentId: null };
        const topics = !input.afterId || input.afterId < topic.id ? [topic] : [];
        return { topics, nextAfterId: null };
      },
      resolve(value) {
        if (!['agent', 'Agent', '智能体'].includes(value)) {
          throw new BusinessError('not_found', 'Unknown demo topic');
        }
        return { id: 'agent', name: 'Agent', aliases: ['智能体'], parentId: null };
      },
    },
    sessions: {
      start(input) {
        return replay(input.userId + ':start:' + input.operationId, input, () => {
          port.topics.resolve(input.topicId);
          if (!Number.isInteger(input.availableMinutes) || input.availableMinutes <= 0) {
            throw new BusinessError('invalid_input', 'Invalid duration');
          }
          const session: LearningSession = {
            ...input,
            id: randomUUID(),
            trigger: 'learning',
            reviewTaskId: null,
            status: 'in_progress',
            startedAt: time(),
            endedAt: null,
            version: 1,
          };
          sessions.set(session.id, session);
          steps.set(session.id, []);
          versions.set(session.id, 1);
          return session;
        });
      },
      resume(input) {
        const session = requireSession(input.userId, input.sessionId);
        if (session.status !== 'completed') {
          const awaiting = steps.get(session.id)!.some((step) => step.status === 'awaiting_answer');
          change(session, awaiting ? 'awaiting_answer' : 'in_progress');
        }
        return getSession(input.userId, input.sessionId).session;
      },
      interrupt(input) {
        const session = requireSession(input.userId, input.sessionId);
        if (session.status !== 'completed') {
          change(session, 'interrupted');
        }
        return getSession(input.userId, input.sessionId).session;
      },
      fail(input) {
        const session = requireSession(input.userId, input.sessionId);
        if (session.status !== 'completed') {
          change(session, 'failed');
        }
        return getSession(input.userId, input.sessionId).session;
      },
    },
    steps: {
      append(input) {
        return replay(
          input.userId + ':' + input.sessionId + ':append:' + input.operationId,
          input,
          () => {
            const session = requireSession(input.userId, input.sessionId);
            const savedSteps = steps.get(session.id)!;
            if (session.status !== 'in_progress' || input.sequence !== savedSteps.length) {
              throw new BusinessError('conflict', 'Step cannot be appended');
            }
            const base = {
              id: randomUUID(),
              sessionId: session.id,
              sequence: input.sequence,
              content: input.content,
              references: structuredClone(input.references),
              createdAt: time(),
            };
            let step: LearningStep;
            if (input.kind === 'question' || input.kind === 'practice') {
              step = {
                ...base,
                kind: input.kind,
                assessmentLevel: input.assessmentLevel,
                status: 'awaiting_answer',
                submission: null,
              };
            } else {
              step = { ...base, kind: input.kind, status: 'completed' };
            }
            savedSteps.push(step);
            change(session, step.status === 'awaiting_answer' ? 'awaiting_answer' : 'in_progress');
            return step;
          },
        );
      },
      submit(input) {
        return replay(
          input.userId + ':' + input.stepId + ':submit:' + input.operationId,
          input,
          () => {
            const session = requireSession(input.userId, input.sessionId);
            const savedSteps = steps.get(session.id)!;
            const index = savedSteps.findIndex((step) => step.id === input.stepId);
            const step = savedSteps[index];
            if (!step || (step.kind !== 'question' && step.kind !== 'practice')) {
              throw new BusinessError('not_found', 'Question not found');
            }
            if (step.status === 'completed') {
              if (step.submission.answer !== input.answer) {
                throw new BusinessError('conflict', 'Answer already submitted');
              }
              return step;
            }
            if (session.status !== 'awaiting_answer') {
              throw new BusinessError('conflict', 'Not awaiting answer');
            }
            const completed: LearningStep = {
              ...step,
              status: 'completed',
              submission: {
                answer: input.answer,
                evaluation: structuredClone(input.evaluation),
                submittedAt: time(),
              },
            };
            savedSteps[index] = completed;
            change(session, 'in_progress');
            return completed;
          },
        );
      },
    },
    completion: {
      complete(input) {
        const session = requireSession(input.userId, input.sessionId);
        const previous = completions.get(session.id);
        if (previous) {
          return structuredClone(previous);
        }
        if (session.status !== 'in_progress') {
          throw new BusinessError('conflict', 'Cannot complete');
        }
        change(session, 'completed');
        // Preset result deliberately does not simulate the business mastery algorithm.
        const result: CompletionResult = {
          sessionId: session.id,
          levelBefore: 0,
          levelAfter: 0,
          reviewTaskId: null,
          reviewDueAt: null,
          completedAt: time(),
          stateVersion: versions.get(session.id)!,
        };
        completions.set(session.id, result);
        return structuredClone(result);
      },
    },
    context: {
      getSession,
      getSubmission(userId, sessionId, stepId) {
        requireSession(userId, sessionId);
        const step = steps.get(sessionId)!.find((item) => item.id === stepId);
        if (
          step &&
          (step.kind === 'question' || step.kind === 'practice') &&
          step.status === 'completed'
        ) {
          return structuredClone(step.submission);
        }
        return null;
      },
      getHistory(scope, kind) {
        return { scope, stateVersion: 0, kind, records: [] };
      },
    },
    knowledge: { query: (input) => demoKnowledge(input.query) },
  };
  return port;
}
