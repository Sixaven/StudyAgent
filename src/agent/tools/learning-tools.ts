import { BusinessError } from '../../business/shared/contracts.js';
import type { Evidence } from '../../business/knowledge/index.js';
import type { AppendStepInput, Evaluation } from '../../business/learning/index.js';
import type { AgentBusinessPort, LearningSnapshot } from '../learning/business-port.js';
import type { JsonValue } from '../../business/shared/contracts.js';
import type { TaskScope, ToolResult } from '../contracts.js';
import { createToolRegistry, type ToolDefinition } from './tools.js';
import {
  canonicalInput,
  integerInput,
  jsonData,
  objectInput,
  objectSchema,
  textInput,
} from './learning-inputs.js';

export function createLearningTools(
  business: AgentBusinessPort,
  scope: TaskScope,
  submission?: { stepId: string; answer: string },
) {
  const evidence = new Map<string, Evidence>();
  const savedSteps = new Set<string>();
  const memo = new Map<string, ToolResult>();
  let noEvidence = false;
  let wroteEvaluation = false;
  let snapshot = business.context.getSession(scope.userId, scope.sessionId);
  function addEvidence(items: readonly Evidence[]): void {
    for (const item of items) {
      evidence.set(item.documentVersionId + ':' + item.chunkId, structuredClone(item));
    }
  }
  addEvidence(snapshot.currentStep?.references ?? []);
  function refresh(): LearningSnapshot {
    snapshot = business.context.getSession(scope.userId, scope.sessionId);
    return snapshot;
  }
  function success(data: unknown): ToolResult {
    return { status: 'success', data: jsonData(data) };
  }
  function write(name: string, input: JsonValue, action: () => unknown): ToolResult {
    const key = name + ':' + canonicalInput(input);
    const previous = memo.get(key);
    if (previous) {
      return previous;
    }
    const result = success(action());
    memo.set(key, result);
    refresh();
    return result;
  }
  const active = ['start', 'continue', 'submit_answer'] as const;
  const definitions: ToolDefinition[] = [
    {
      description: {
        name: 'search_evidence',
        kind: 'read',
        description: '检索可信证据；无资料时不得编造。',
        parameters: objectSchema(
          {
            query: { type: 'string', maxLength: 500 },
            count: { type: 'integer', minimum: 1, maximum: 5 },
          },
          ['query'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['query', 'count']);
        return { query: textInput(input.query, 500), count: integerInput(input.count ?? 3, 1, 5) };
      },
      execute(value) {
        const input = value as { query: string; count: number };
        const result = business.knowledge.query({
          ...input,
          requestId: scope.requestId,
          intent: scope.action === 'submit_answer' ? 'practice_feedback' : 'learning',
        });
        if (result.status === 'unavailable') {
          return { status: 'unavailable', reason: result.reason };
        }
        noEvidence = result.status === 'no_evidence';
        addEvidence(result.evidence);
        return success({
          ...result,
          evidence: result.evidence.map((item) => ({
            ...item,
            evidenceId: item.documentVersionId + ':' + item.chunkId,
          })),
        });
      },
    },
    {
      description: {
        name: 'read_history',
        kind: 'read',
        description: '读取当前主题的有限学习历史。',
        parameters: objectSchema(
          {
            kind: { type: 'string', enum: ['sessions', 'mastery', 'reviews'] },
            limit: { type: 'integer', minimum: 1, maximum: 10 },
          },
          ['kind'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['kind', 'limit']);
        if (!['sessions', 'mastery', 'reviews'].includes(String(input.kind))) {
          throw new Error('Unknown history kind');
        }
        return { kind: input.kind as string, limit: integerInput(input.limit ?? 5, 1, 10) };
      },
      execute(value) {
        const input = value as { kind: 'sessions' | 'mastery' | 'reviews'; limit: number };
        const current = refresh();
        return success(
          business.context.getHistory(current.scope, input.kind, { limit: input.limit }),
        );
      },
    },
    {
      description: {
        name: 'save_step',
        kind: 'write',
        description: '保存完整教学步骤；题目保存后等待回答。',
        parameters: objectSchema(
          {
            kind: {
              type: 'string',
              enum: ['explanation', 'question', 'practice', 'feedback', 'summary'],
            },
            content: { type: 'string', maxLength: 12000 },
            assessmentLevel: { type: 'integer', minimum: 1, maximum: 4 },
            evidenceIds: { type: 'array', items: { type: 'string' }, maxItems: 5 },
          },
          ['kind', 'content', 'evidenceIds'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['kind', 'content', 'assessmentLevel', 'evidenceIds']);
        if (
          !['explanation', 'question', 'practice', 'feedback', 'summary'].includes(
            String(input.kind),
          ) ||
          !Array.isArray(input.evidenceIds) ||
          input.evidenceIds.length > 5
        ) {
          throw new Error('Invalid learning step');
        }
        const references = input.evidenceIds.map((id) => textInput(id, 500));
        const result: Record<string, JsonValue> = {
          kind: input.kind as string,
          content: textInput(input.content),
          evidenceIds: references,
        };
        if (input.kind === 'question' || input.kind === 'practice') {
          result.assessmentLevel = integerInput(input.assessmentLevel, 1, 4);
        } else if (input.assessmentLevel !== undefined) {
          throw new Error('Only assessed steps have a level');
        }
        return result;
      },
      execute(value) {
        return write('save_step', value, () => {
          const current = refresh();
          if (
            scope.action === 'submit_answer' &&
            submission &&
            !business.context.getSubmission(scope.userId, scope.sessionId, submission.stepId)
          ) {
            throw new BusinessError('conflict', 'Save the evaluation first');
          }
          const input = value as {
            kind: AppendStepInput['kind'];
            content: string;
            assessmentLevel?: 1 | 2 | 3 | 4;
            evidenceIds: string[];
          };
          if (current.session.status !== 'in_progress') {
            throw new BusinessError('conflict', 'Session cannot accept a new step');
          }
          if (input.evidenceIds.length === 0) {
            throw new BusinessError('invalid_input', 'Teaching steps require evidence');
          }
          const references = input.evidenceIds.map((id) => {
            const found = evidence.get(id);
            if (!found) {
              throw new BusinessError('invalid_input', 'Unknown evidence');
            }
            return structuredClone(found);
          });
          const base = {
            userId: scope.userId,
            sessionId: scope.sessionId,
            operationId: scope.requestId + ':save:' + current.nextSequence,
            sequence: current.nextSequence,
            content: input.content,
            references,
          };
          let command: AppendStepInput;
          if (input.kind === 'question' || input.kind === 'practice') {
            command = { ...base, kind: input.kind, assessmentLevel: input.assessmentLevel! };
          } else {
            command = { ...base, kind: input.kind };
          }
          const step = business.steps.append(command);
          savedSteps.add(step.id);
          return step;
        });
      },
    },
    {
      description: {
        name: 'submit_evaluation',
        kind: 'write',
        description: '评价原题的原始答案，不决定长期掌握度。',
        parameters: objectSchema(
          {
            result: { type: 'string', enum: ['correct', 'partial', 'incorrect'] },
            feedback: { type: 'string', maxLength: 12000 },
          },
          ['result', 'feedback'],
        ),
      },
      actions: ['submit_answer'],
      validate(value) {
        const input = objectInput(value, ['result', 'feedback']);
        if (!['correct', 'partial', 'incorrect'].includes(String(input.result))) {
          throw new Error('Invalid evaluation');
        }
        return { result: input.result as string, feedback: textInput(input.feedback) };
      },
      execute(value) {
        if (!submission) {
          throw new BusinessError('not_allowed', 'No trusted answer');
        }
        return write('submit_evaluation', value, () => {
          const step = business.steps.submit({
            userId: scope.userId,
            sessionId: scope.sessionId,
            stepId: submission.stepId,
            operationId: scope.requestId + ':evaluate:' + submission.stepId,
            answer: submission.answer,
            evaluation: value as unknown as Evaluation,
          });
          wroteEvaluation = true;
          return step;
        });
      },
    },
    {
      description: {
        name: 'complete_session',
        kind: 'write',
        description: '总结已保存且无待回答问题后结算会话。',
        parameters: objectSchema({}, []),
      },
      actions: ['continue', 'submit_answer'],
      validate(value) {
        objectInput(value, []);
        return {};
      },
      execute(value) {
        return write('complete_session', value, () => {
          const current = refresh();
          if (
            !current.completion &&
            (current.currentStep?.kind !== 'summary' || current.session.status !== 'in_progress')
          ) {
            throw new BusinessError('conflict', 'Save a summary before completion');
          }
          return business.completion.complete({
            userId: scope.userId,
            sessionId: scope.sessionId,
            operationId: scope.requestId + ':complete',
          });
        });
      },
    },
  ];
  return {
    registry: createToolRegistry(definitions),
    refresh,
    evidenceFragments: () =>
      [...evidence.entries()].map(([id, item]) => ({
        id,
        source: 'evidence' as const,
        required: true,
        data: jsonData({ evidenceId: id, ...item }),
      })),
    savedSteps,
    finalReason(): 'completed' | 'no_evidence' | 'incomplete' {
      const current = refresh();
      if (scope.action === 'submit_answer' && !wroteEvaluation) {
        return 'incomplete';
      }
      if (current.completion || savedSteps.size > 0) {
        return 'completed';
      }
      if (noEvidence && !wroteEvaluation) {
        return 'no_evidence';
      }
      return 'incomplete';
    },
  };
}
