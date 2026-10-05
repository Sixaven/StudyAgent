import { randomUUID } from 'node:crypto';
import { BusinessError } from '../../business/shared/contracts.js';
import type { AgentBusinessPort, LearningSnapshot } from './business-port.js';
import type { EventSink, TaskAction, TaskResult, BusinessFacts } from '../contracts.js';
import { createLearningTools } from '../tools/learning-tools.js';
import { jsonData } from '../tools/learning-inputs.js';
import { createContextBuilder, type ContextOptions } from '../runtime/context.js';
import type { EngineSelection } from '../engines/contracts.js';
import { createManualEngine } from '../engines/manual.js';
import type { RuntimeLimits } from '../runtime/limits.js';
import { learningPrompt } from './prompts.js';
import { learningFragments, projectLearningContext } from '../context/projection.js';
import type { LearningWriteObserver, ReplyStreamingOptions } from '../streaming/contracts.js';

export type LearningAction =
  | {
      action: 'start';
      userId: string;
      requestId: string;
      topic: string;
      availableMinutes: number;
      goal: string;
    }
  | {
      action: 'continue' | 'resume' | 'interrupt';
      userId: string;
      requestId: string;
      sessionId: string;
    }
  | {
      action: 'submit_answer';
      userId: string;
      requestId: string;
      sessionId: string;
      stepId: string;
      answer: string;
    };
export interface LearningResult {
  status:
    | 'task'
    | 'display'
    | 'needs_clarification'
    | 'conflict'
    | 'busy'
    | 'not_found'
    | 'invalid_input';
  message?: string;
  snapshot?: LearningSnapshot;
  task?: TaskResult;
}
export function snapshotFacts(snapshot: LearningSnapshot): BusinessFacts {
  return { scope: snapshot.scope, stateVersion: snapshot.stateVersion, data: jsonData(snapshot) };
}

export function createLearningRunner(
  options: EngineSelection & {
    business: AgentBusinessPort;
    events?: EventSink;
    onSnapshot?: (snapshot: LearningSnapshot) => void;
    context?: ContextOptions;
    limits?: Partial<RuntimeLimits>;
    reply?: ReplyStreamingOptions;
    writes?: LearningWriteObserver;
  },
) {
  const engine = options.engine ?? createManualEngine(options.model);
  const running = new Map<string, { controller: AbortController; finished: Promise<void> }>();
  const starting = new Set<string>();
  const business = options.business;

  async function run(input: LearningAction, signal?: AbortSignal): Promise<LearningResult> {
    for (const value of [input.userId, input.requestId]) {
      if (typeof value !== 'string' || !value.trim()) {
        return { status: 'invalid_input', message: '用户与请求标识不能为空。' };
      }
    }
    const startKey = input.userId + ':' + input.requestId;
    if (input.action === 'start' && starting.has(startKey)) {
      return { status: 'busy', message: '相同开始请求正在执行。' };
    }
    if (input.action === 'start') {
      starting.add(startKey);
    }
    let lockKey: string | undefined;
    let release: (() => void) | undefined;
    try {
      signal?.throwIfAborted();
      let sessionId: string;
      if (input.action === 'start') {
        let topic;
        try {
          topic = business.topics.resolve(input.topic);
        } catch (error) {
          if (error instanceof BusinessError && ['not_found', 'conflict'].includes(error.code)) {
            return {
              status: 'needs_clarification',
              message: '请使用明确的已有主题名称或 ID。演示主题：Agent。',
            };
          }
          throw error;
        }
        sessionId = business.sessions.start({
          userId: input.userId,
          topicId: topic.id,
          originalRequest: input.topic,
          availableMinutes: input.availableMinutes,
          goal: input.goal,
          operationId: input.requestId + ':start',
        }).id;
      } else {
        sessionId = input.sessionId;
      }
      let snapshot = business.context.getSession(input.userId, sessionId);
      const key = input.userId + ':' + sessionId;
      const active = running.get(key);
      if (input.action === 'interrupt') {
        if (active) {
          active.controller.abort();
          await active.finished;
        }
        snapshot = business.context.getSession(input.userId, sessionId);
        if (snapshot.session.status !== 'completed') {
          business.sessions.interrupt({
            userId: input.userId,
            sessionId,
            operationId: input.requestId + ':interrupt',
          });
        }
        return {
          status: 'display',
          snapshot: business.context.getSession(input.userId, sessionId),
        };
      }
      if (active) {
        return { status: 'busy', message: '当前会话正在执行，请等待或中断。' };
      }

      let submission: { stepId: string; answer: string } | undefined;
      if (input.action === 'submit_answer') {
        if (typeof input.answer !== 'string' || !input.answer.trim()) {
          return { status: 'invalid_input', message: '答案不能为空。' };
        }
        const saved = business.context.getSubmission(input.userId, sessionId, input.stepId);
        if (saved) {
          if (saved.answer !== input.answer) {
            return { status: 'conflict', message: '该题已有不同答案。', snapshot };
          }
          return {
            status: 'display',
            message: '答案已处理，不重复评价；需要后续内容时继续学习。',
            snapshot,
          };
        }
        if (
          snapshot.currentStep?.id !== input.stepId ||
          snapshot.currentStep.status !== 'awaiting_answer'
        ) {
          return { status: 'conflict', message: '当前没有对应的待回答题目。', snapshot };
        }
        submission = { stepId: input.stepId, answer: input.answer };
      }
      if (
        input.action === 'resume' ||
        ['interrupted', 'failed'].includes(snapshot.session.status)
      ) {
        business.sessions.resume({
          userId: input.userId,
          sessionId,
          operationId: input.requestId + ':resume',
        });
        snapshot = business.context.getSession(input.userId, sessionId);
      }
      if (
        input.action === 'resume' ||
        snapshot.session.status === 'completed' ||
        (snapshot.session.status === 'awaiting_answer' && input.action !== 'submit_answer') ||
        (input.action === 'start' && snapshot.nextSequence > 0)
      ) {
        return { status: 'display', snapshot };
      }
      const controller = new AbortController();
      const finished = new Promise<void>((resolve) => {
        release = resolve;
      });
      running.set(key, { controller, finished });
      lockKey = key;
      const taskSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const scope = {
        userId: input.userId,
        sessionId,
        requestId: input.requestId,
        action: input.action as TaskAction,
      };
      const tools = createLearningTools(business, scope, submission, options.writes);
      const context = createContextBuilder({
        ...options.context,
        system: learningPrompt(scope.action),
        project: projectLearningContext,
      });
      options.onSnapshot?.(structuredClone(snapshot));
      const task = await engine.run(
        {
          taskId: randomUUID(),
          scope,
          text: submission
            ? '请评价原始答案：\n' + submission.answer
            : '执行学习动作：' + input.action,
          facts: snapshotFacts(snapshot),
          fragments: tools.evidenceFragments(),
        },
        {
          tools: tools.registry,
          ...(options.context ? { modelBudget: options.context } : {}),
          buildContext: (state, descriptions) =>
            context(
              {
                ...state,
                input: { ...state.input, fragments: learningFragments(state) },
              },
              descriptions,
            ),
          onContext: tools.observeContext,
          ...(options.events ? { events: options.events } : {}),
          ...(options.reply ? { reply: options.reply } : {}),
          ...(options.limits ? { limits: options.limits } : {}),
          refreshFacts: () => snapshotFacts(tools.refresh()),
          finalReason: () => tools.finalReason(),
          afterToolReason: () => tools.deliveryReason(),
        },
        taskSignal,
      );
      return { status: 'task', task, snapshot: tools.refresh() };
    } catch (error) {
      if (error instanceof BusinessError) {
        if (
          error.code === 'not_found' ||
          error.code === 'conflict' ||
          error.code === 'invalid_input'
        ) {
          return { status: error.code, message: '学习操作被拒绝：' + error.code };
        }
      }
      throw error;
    } finally {
      if (lockKey) {
        running.delete(lockKey);
        release?.();
      }
      if (input.action === 'start') {
        starting.delete(startKey);
      }
    }
  }
  return { run };
}
