import type { Evidence } from '../../business/knowledge/index.js';
import type { AppendStepInput, Evaluation } from '../../business/learning/index.js';
import type { AgentBusinessPort, LearningSnapshot } from '../learning/business-port.js';
import type { JsonValue } from '../../business/shared/contracts.js';
import type { ContextSnapshot, TaskScope, ToolResult } from '../contracts.js';
import { evidenceId, evidenceItems } from '../context/evidence-selection.js';
import { uniqueEvidence } from '../context/projection.js';
import {
  createToolRegistry,
  ToolInputError,
  type ToolDefinition,
  type ToolExecutionContext,
} from './tools.js';
import {
  observeSafely,
  type LearningWriteAssociation,
  type LearningWriteObserver,
} from '../streaming/contracts.js';
import { ToolError } from './tool-errors.js';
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
  writes?: LearningWriteObserver,
) {
  const evidence = new Map<string, Evidence>();
  const offeredEvidence = new Set<string>();
  const savedSteps = new Set<string>();
  const memo = new Map<
    string,
    { result: ToolResult; association?: LearningWriteAssociation & { stepId: string } }
  >();
  let noEvidence = false;
  let wroteEvaluation = false;
  let wroteCompletion = false;
  let snapshot = business.context.getSession(scope.userId, scope.sessionId);
  function addEvidence(items: readonly Evidence[]): void {
    uniqueEvidence([...evidence.values(), ...items]);
    for (const item of items) {
      evidence.set(item.documentVersionId + ':' + item.chunkId, structuredClone(item));
    }
  }
  addEvidence(snapshot.currentStep?.references ?? []);
  if (scope.action === 'submit_answer') {
    for (const id of evidence.keys()) {
      offeredEvidence.add(id);
    }
  }
  function refresh(): LearningSnapshot {
    snapshot = business.context.getSession(scope.userId, scope.sessionId);
    return snapshot;
  }
  function success(data: unknown): ToolResult {
    return { status: 'success', data: jsonData(data) };
  }
  function association(
    context: ToolExecutionContext,
    operationId: string | null,
    kind: LearningWriteAssociation['kind'],
    reused: boolean,
    stepId?: string,
  ): LearningWriteAssociation {
    return {
      callId: context.callId,
      round: context.round,
      ...(context.runtimeTaskId !== undefined ? { runtimeTaskId: context.runtimeTaskId } : {}),
      ...(context.toolIndex !== undefined ? { toolIndex: context.toolIndex } : {}),
      operationId,
      sessionId: scope.sessionId,
      kind,
      reused,
      ...(stepId ? { stepId } : {}),
    };
  }
  function write(
    name: string,
    input: JsonValue,
    action: (
      register: (operationId: string, kind: 'step' | 'evaluation', stepId?: string) => void,
    ) => unknown,
    context?: ToolExecutionContext,
  ): ToolResult {
    const key = name + ':' + canonicalInput(input);
    const previous = memo.get(key);
    if (previous) {
      if (previous.association && context) {
        const original = previous.association;
        const reused = {
          ...association(context, original.operationId, original.kind, true, original.stepId),
          stepId: original.stepId,
        };
        observeSafely(() => writes?.beforeWrite?.(reused));
        observeSafely(() => writes?.saved?.(reused));
      }
      return previous.result;
    }
    let pending: LearningWriteAssociation | undefined;
    const data = action((operationId, kind, stepId) => {
      if (context) {
        pending = association(context, operationId, kind, false, stepId);
        observeSafely(() => writes?.beforeWrite?.(pending!));
      }
    });
    const result = success(data);
    let saved: (LearningWriteAssociation & { stepId: string }) | undefined;
    if (
      pending &&
      data &&
      typeof data === 'object' &&
      'id' in data &&
      typeof data.id === 'string'
    ) {
      saved = { ...pending, stepId: data.id };
      observeSafely(() => writes?.saved?.(saved!));
    }
    memo.set(key, { result, ...(saved ? { association: saved } : {}) });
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
            count: { type: 'integer', minimum: 1, maximum: 5, description: '可省略，默认 3。' },
          },
          ['query'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['query', 'count']);
        return {
          query: textInput(input.query, 500, 'query'),
          count: integerInput(input.count === undefined ? 3 : input.count, 1, 5, 'count'),
        };
      },
      execute(value) {
        const input = value as { query: string; count: number };
        const result = business.knowledge.query({
          ...input,
          requestId: scope.requestId,
          intent: scope.action === 'submit_answer' ? 'practice_feedback' : 'learning',
        });
        if (result.status === 'unavailable') {
          return {
            status: 'unavailable',
            reason: result.reason,
            hint: '资料检索服务暂不可用；说明暂时无法检索，不要当作无匹配或编造资料。',
          };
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
            limit: { type: 'integer', minimum: 1, maximum: 10, description: '可省略，默认 5。' },
          },
          ['kind'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['kind', 'limit']);
        if (
          typeof input.kind !== 'string' ||
          !['sessions', 'mastery', 'reviews'].includes(input.kind)
        ) {
          throw new ToolInputError(
            'kind 不是有效的历史类型。',
            'kind',
            '选择 sessions、mastery 或 reviews。',
          );
        }
        return {
          kind: input.kind,
          limit: integerInput(input.limit === undefined ? 5 : input.limit, 1, 10, 'limit'),
        };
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
        description:
          '保存完整教学步骤。explanation 为讲解，question/practice 为待回答活动；题目保存后等待回答。作答动作应先保存评价；引用使用已有 evidenceId。',
        parameters: objectSchema(
          {
            kind: {
              type: 'string',
              enum: ['explanation', 'question', 'practice', 'feedback', 'summary'],
            },
            content: { type: 'string', maxLength: 12000 },
            assessmentLevel: {
              type: 'integer',
              minimum: 1,
              maximum: 4,
              description:
                '仅 kind=question/practice 时必须提供；explanation/feedback/summary 必须省略此字段。',
            },
            evidenceIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
          },
          ['kind', 'content', 'evidenceIds'],
        ),
      },
      actions: active,
      validate(value) {
        const input = objectInput(value, ['kind', 'content', 'assessmentLevel', 'evidenceIds']);
        if (
          typeof input.kind !== 'string' ||
          !['explanation', 'question', 'practice', 'feedback', 'summary'].includes(input.kind)
        ) {
          throw new ToolInputError(
            'kind 不是有效的学习步骤类型。',
            'kind',
            '选择 explanation、question、practice、feedback 或 summary；需用户回答的内容使用 question/practice。',
          );
        }
        if (
          !Array.isArray(input.evidenceIds) ||
          input.evidenceIds.length < 1 ||
          input.evidenceIds.length > 5
        ) {
          throw new ToolInputError(
            'evidenceIds 必须包含 1–5 个证据标识。',
            'evidenceIds',
            '从已检索证据或当前题目的引用中选择 evidenceId；没有证据时先检索。',
          );
        }
        const references = input.evidenceIds.map((id, index) =>
          textInput(id, 500, 'evidenceIds[' + index + ']'),
        );
        const result: Record<string, JsonValue> = {
          kind: input.kind as string,
          content: textInput(input.content),
          evidenceIds: references,
        };
        if (input.kind === 'question' || input.kind === 'practice') {
          result.assessmentLevel = integerInput(input.assessmentLevel, 1, 4, 'assessmentLevel');
        } else if (input.assessmentLevel !== undefined) {
          throw new ToolInputError(
            'assessmentLevel 只适用于 question/practice。',
            'assessmentLevel',
            '讲解、反馈和总结省略 assessmentLevel；如果内容要求用户回答，改用 question/practice 并提供 1–4 的考查等级。',
          );
        }
        return result;
      },
      execute(value, context) {
        return write(
          'save_step',
          value,
          (register) => {
            const current = refresh();
            if (
              scope.action === 'submit_answer' &&
              submission &&
              !business.context.getSubmission(scope.userId, scope.sessionId, submission.stepId)
            ) {
              throw new ToolError(
                'conflict',
                '当前答案的评价尚未保存。',
                '先提交当前答案的评价，再保存后续教学内容。',
              );
            }
            const input = value as {
              kind: AppendStepInput['kind'];
              content: string;
              assessmentLevel?: 1 | 2 | 3 | 4;
              evidenceIds: string[];
            };
            if (current.session.status !== 'in_progress') {
              if (current.session.status === 'awaiting_answer') {
                throw new ToolError(
                  'conflict',
                  '当前步骤正在等待用户回答。',
                  '展示已有问题并结束本次任务，不要追加新步骤。',
                );
              }
              throw new ToolError(
                'conflict',
                '当前会话不是进行中状态，不能追加步骤。',
                '已完成会话仅可回顾；中断或失败会话由用户恢复后继续。',
              );
            }
            if (input.evidenceIds.length === 0) {
              throw new ToolInputError(
                '教学内容缺少证据引用。',
                'evidenceIds',
                '先检索资料，再选择已有证据标识。',
              );
            }
            const references = input.evidenceIds.map((id) => {
              const found = evidence.get(id);
              if (!found || !offeredEvidence.has(id)) {
                throw new ToolInputError(
                  '引用不属于当前可用证据。',
                  'evidenceIds',
                  '使用检索结果或当前题目提供的 evidenceId，不要生成新的标识或 URL。',
                );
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
            register(base.operationId, 'step');
            const step = business.steps.append(command);
            savedSteps.add(step.id);
            return step;
          },
          context,
        );
      },
    },
    {
      description: {
        name: 'submit_evaluation',
        kind: 'write',
        description:
          '评价当前题目的原始答案，只提交 result 和 feedback。应用绑定原题及原始答案；重复调用返回首次评价，不覆盖。反馈随评价保存，无需重复保存同内容反馈步骤；不决定长期掌握度。',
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
        if (
          typeof input.result !== 'string' ||
          !['correct', 'partial', 'incorrect'].includes(input.result)
        ) {
          throw new ToolInputError(
            'result 不是有效的评价结果。',
            'result',
            '选择 correct、partial 或 incorrect。',
          );
        }
        return { result: input.result, feedback: textInput(input.feedback, 12000, 'feedback') };
      },
      execute(value, context) {
        if (!submission) {
          throw new ToolError(
            'not_allowed',
            '当前任务没有可评价的用户答案。',
            '等待用户提交答案，不要自行生成或补传 answer。',
          );
        }
        const saved = business.context.getSubmission(
          scope.userId,
          scope.sessionId,
          submission.stepId,
        );
        if (saved) {
          if (saved.answer !== submission.answer) {
            throw new ToolError(
              'conflict',
              '该题已经保存了不同的答案。',
              '保留原答案与评价并说明冲突，不能覆盖提交结果。',
            );
          }
          wroteEvaluation = true;
          const original = memo.get('submit_evaluation:' + canonicalInput(value))?.association;
          const reused = {
            ...association(
              context,
              original?.operationId ?? null,
              'evaluation',
              true,
              submission.stepId,
            ),
            stepId: submission.stepId,
          };
          observeSafely(() => writes?.beforeWrite?.(reused));
          observeSafely(() => writes?.saved?.(reused));
          return success({ stepId: submission.stepId, submission: saved, alreadySubmitted: true });
        }
        return write(
          'submit_evaluation',
          value,
          (register) => {
            const operationId = scope.requestId + ':evaluate:' + submission.stepId;
            register(operationId, 'evaluation', submission.stepId);
            const step = business.steps.submit({
              userId: scope.userId,
              sessionId: scope.sessionId,
              stepId: submission.stepId,
              operationId,
              answer: submission.answer,
              evaluation: value as unknown as Evaluation,
            });
            wroteEvaluation = true;
            return step;
          },
          context,
        );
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
          if (!current.completion && current.session.status === 'awaiting_answer') {
            throw new ToolError(
              'conflict',
              '当前步骤正在等待用户回答，不能结算会话。',
              '展示已有问题并结束本次任务，等待用户作答。',
            );
          }
          if (!current.completion && current.session.status !== 'in_progress') {
            throw new ToolError(
              'conflict',
              '当前会话不在进行中状态。',
              '让用户恢复会话后再继续，不要反复提交完成操作。',
            );
          }
          if (
            !current.completion &&
            (current.currentStep?.kind !== 'summary' || current.session.status !== 'in_progress')
          ) {
            throw new ToolError(
              'conflict',
              '尚未保存学习总结，不能完成会话。',
              '先保存完整的 summary 步骤，再请求完成会话。',
            );
          }
          const completion = business.completion.complete({
            userId: scope.userId,
            sessionId: scope.sessionId,
            operationId: scope.requestId + ':complete',
          });
          wroteCompletion = true;
          return completion;
        });
      },
    },
  ];
  function deliveryReason(): 'completed' | null {
    if (scope.action === 'submit_answer' && !wroteEvaluation) {
      return null;
    }
    const deliveredQuestion =
      snapshot.session.status === 'awaiting_answer' &&
      snapshot.currentStep?.status === 'awaiting_answer' &&
      savedSteps.has(snapshot.currentStep.id);
    if ((wroteCompletion && snapshot.completion) || deliveredQuestion) {
      return 'completed';
    }
    return null;
  }
  return {
    observeContext(context: ContextSnapshot): void {
      for (const fragment of context.fragments ?? []) {
        const id = evidenceId(fragment.data);
        if (fragment.source === 'evidence' && id && evidence.has(id)) {
          offeredEvidence.add(id);
        }
      }
      for (const message of context.messages) {
        for (const item of evidenceItems(message) ?? []) {
          const id = evidenceId(item);
          if (id && evidence.has(id)) {
            offeredEvidence.add(id);
          }
        }
      }
    },
    registry: createToolRegistry(definitions),
    refresh,
    evidenceFragments: () =>
      [...evidence.entries()].map(([id, item]) => ({
        id,
        source: 'evidence' as const,
        required: scope.action === 'submit_answer',
        data: jsonData({ evidenceId: id, ...item }),
      })),
    savedSteps,
    deliveryReason,
    finalReason(): 'completed' | 'no_evidence' | 'incomplete' {
      refresh();
      if (scope.action === 'submit_answer' && !wroteEvaluation) {
        return 'incomplete';
      }
      if (deliveryReason()) {
        return 'completed';
      }
      if (noEvidence && !wroteEvaluation) {
        return 'no_evidence';
      }
      return 'incomplete';
    },
  };
}
