import { withExecutionObservation, observeExecution } from '../../../agent/observability/scope.js';
import type { ExecutionObserver } from '../../../agent/observability/contracts.js';
import {
  emitContextDiagnostic,
  type ContextDiagnosticSink,
} from '../../../agent/context/diagnostics.js';
import {
  ChatExecutionError,
  isActiveStatus,
  type ExternalTask,
  type ResolvedChatAction,
  type TaskOutcome,
} from '../contracts.js';
import type { ChatObserver, ChatReadUnit } from '../ports.js';
import type { ChatQueries } from './queries.js';
import type { ChatRecovery } from './lifecycle.js';
import type { MessagePage } from '../../../business/learning/index.js';
import type { ReplyStreams } from '../streaming/reply-streams.js';
import type { ReplyPreviewInput, ReplyDiscardReason } from '../streaming/contracts.js';

/** Bounded persisted input, read before the current user message. */
export interface ChatTurnContext {
  page: MessagePage;
  previousAction: ResolvedChatAction | null;
}

export interface ExecutionHooks {
  diagnostic?: ContextDiagnosticSink;
  resolved(action: ResolvedChatAction): void;
  session(sessionId: string): void;
  runtime(taskId: string): void;
  progress(phase: 'processing' | 'searching' | 'saving'): void;
  /** Trusted source-to-message association, supplied only after the business write committed. */
  saved(reply?: { sourceId: string; messageId: string }): void;
  preview?(input: ReplyPreviewInput): string | null;
  discardPreview?(sourceId: string, reason: ReplyDiscardReason): void;
}
export interface ChatRunResult {
  outcome: TaskOutcome;
  runtimeReason: string | null;
  success: boolean;
}
export type ChatRun = (
  task: ExternalTask,
  text: string,
  sessionId: string | null,
  hooks: ExecutionHooks,
  signal: AbortSignal,
  turn?: ChatTurnContext,
) => Promise<ChatRunResult>;

export class ChatExecution {
  private active: { taskId: string; controller: AbortController; done: Promise<void> } | null =
    null;
  private closing = false;

  constructor(
    private readonly unit: ChatReadUnit,
    private readonly queries: ChatQueries,
    private readonly run: ChatRun,
    private readonly observe: ChatObserver,
    private readonly timeoutMs = 180_000,
    private readonly recovery?: ChatRecovery,
    private readonly diagnostic?: ContextDiagnosticSink,
    private readonly replies?: ReplyStreams,
    private readonly executionObserver?: ExecutionObserver,
    private readonly modelMode: 'script' | 'real' = 'script',
  ) {}

  get writable(): boolean {
    return !this.closing;
  }

  dispatch = (task: ExternalTask, text: string, sessionId: string | null): void => {
    const controller = new AbortController();
    this.replies?.start(task.taskId);
    // The microtask starts only after acceptance committed and reserved this slot.
    const done = Promise.resolve().then(() =>
      withExecutionObservation(task, this.executionObserver, () =>
        this.execute(task, text, sessionId, controller),
      ),
    );
    this.active = { taskId: task.taskId, controller, done };
    // A storage failure can leave a durable running record for startup recovery.
    // Never repeat the accepted input or produce an unhandled rejection.
    void done.catch(() => {});
  };

  stop(taskId: string): void {
    if (this.active?.taskId === taskId) {
      this.replies?.freeze(taskId);
      this.active.controller.abort('user_stop');
    }
  }

  private publish(event: Parameters<ChatObserver>[0]): void {
    try {
      this.observe(event);
    } catch {
      // A disconnected observer cannot change execution facts.
    }
  }

  private async execute(
    initial: ExternalTask,
    text: string,
    sessionId: string | null,
    controller: AbortController,
  ) {
    observeExecution({ kind: 'execution_started', summary: 'accepted' });
    const freeze = () => this.replies?.freeze(initial.taskId);
    controller.signal.addEventListener('abort', freeze, { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const scope = initial;
    const update = (patch: Partial<ExternalTask>) =>
      this.unit.run((work) => {
        const task = work.tasks.getTask(scope, initial.taskId)!;
        return work.tasks.updateTask(
          { ...task, ...patch, updatedAt: new Date().toISOString() },
          task.revision,
        );
      });
    const saved: ExecutionHooks['saved'] = (reply) => {
      const view = this.unit.run((work) => {
        const task = work.tasks.getTask(scope, initial.taskId)!;
        const messages = work.getArtifacts(scope, initial.taskId).messages;
        const fresh = messages.filter(
          (message) => !(task.artifactMessageIds ?? []).includes(message.id),
        );
        const next = work.tasks.updateTask(
          {
            ...task,
            artifactMessageIds: messages.map((m) => m.id),
            updatedAt: new Date().toISOString(),
          },
          task.revision,
        );
        return { task: next, fresh, messages };
      });
      let committedDraftId: string | null = null;
      if (reply) {
        const committed = view.messages.find(
          (message) => message.id === reply.messageId && message.role === 'assistant',
        );
        if (!committed) {
          throw new Error('A reply preview must commit to a saved assistant artifact');
        }
        committedDraftId =
          this.replies?.commit(initial.taskId, reply.sourceId).committedDraftId ?? null;
        if (!view.fresh.some((message) => message.id === committed.id)) {
          view.fresh.push(committed);
        }
      }
      const streamRevision = this.replies?.snapshot(initial.taskId).streamRevision ?? 0;
      for (const message of view.fresh) {
        observeExecution({ kind: 'message_saved', summary: message.id });
        this.publish({
          type: 'message_saved',
          taskId: initial.taskId,
          message,
          taskRevision: view.task.revision,
          streamRevision,
          committedDraftId: message.id === reply?.messageId ? committedDraftId : null,
        });
      }
    };
    const hooks: ExecutionHooks = {
      diagnostic: (record) =>
        emitContextDiagnostic(this.diagnostic, {
          ...record,
          requestId: initial.requestId,
          taskId: initial.taskId,
        }),
      resolved: (action) => {
        update({ action });
        observeExecution({ kind: 'route_resolved', summary: action.action });
      },
      session: (id) => {
        this.unit.run((work) => {
          const task = work.tasks.getTask(scope, initial.taskId)!;
          if (!task.action) {
            throw new Error('Action must be resolved before session creation');
          }
          work.tasks.updateTask(
            {
              ...task,
              action: { ...task.action, sessionId: id },
              updatedAt: new Date().toISOString(),
            },
            task.revision,
          );
          const pointer = work.tasks.getPointer(scope);
          work.tasks.setPointer(scope, { ...pointer, currentSessionId: id });
        });
      },
      runtime: (runtimeTaskId) => {
        update({ runtimeTaskId });
      },
      progress: (phase) => this.publish({ type: 'task_progress', taskId: initial.taskId, phase }),
      saved,
      preview: (input) => {
        if (controller.signal.aborted) {
          return null;
        }
        return this.replies?.update(initial.taskId, input) ?? null;
      },
      discardPreview: (sourceId, reason) => {
        if (controller.signal.aborted) {
          return;
        }
        this.replies?.discard(initial.taskId, sourceId, reason);
      },
    };
    let result: ChatRunResult | undefined;
    let failure = false;
    let failureReason: string | null = null;
    try {
      hooks.progress('processing');
      const turn = this.unit.run((work): ChatTurnContext => {
        const current = work
          .getArtifacts(scope, initial.taskId)
          .messages.find((message) => message.id === initial.userMessageId);
        if (!current) {
          throw new Error('Accepted user message is missing');
        }
        const page = work.getMessages(scope, current.sequence, 6);
        const previous = [...page.messages].reverse().find((message) => message.role === 'user');
        const previousTask = previous?.origin.taskId
          ? work.tasks.getTask(scope, previous.origin.taskId)
          : null;
        return {
          page,
          previousAction:
            previousTask?.status === 'completed' &&
            previousTask.outcome === 'needs_clarification' &&
            previousTask.action?.sessionId === sessionId
              ? previousTask.action
              : null,
        };
      });
      result = await this.run(initial, text, sessionId, hooks, controller.signal, turn);
    } catch (error) {
      failure = true;
      if (error instanceof ChatExecutionError) {
        failureReason = error.code;
      }
    } finally {
      clearTimeout(timer);
      try {
        hooks.progress('saving');
        saved();
        const failed = failure || !result?.success;
        const cancelled =
          failed && controller.signal.aborted && controller.signal.reason === 'user_stop';
        const current = this.queries.task(initial.taskId).task;
        if (failed) {
          this.recovery?.interrupt(current);
        }
        const safe = failed && !!this.recovery?.canResume(current);
        let reason: string | null = null;
        if (failed) {
          reason = failureReason ?? result?.runtimeReason ?? 'execution_error';
          if (controller.signal.aborted) {
            reason = 'deadline';
            if (cancelled) {
              reason = 'user_stop';
            } else if (this.closing) {
              reason = 'server_shutdown';
            }
          }
        }
        let status: ExternalTask['status'] = 'completed';
        if (cancelled) {
          status = 'cancelled';
        } else if (failed) {
          status = 'failed';
        }
        const nonRetryable = [
          'route_protocol_error',
          'model_protocol_error',
          'context_overflow',
        ].includes(reason ?? '');
        const messages: Record<string, string> = {
          route_protocol_error: '意图解析返回了无效格式，请重新发送消息。',
          model_protocol_error: '模型返回了无效响应，请重新发送消息。',
          model_error: '模型服务调用失败，请稍后再试。',
          model_timeout: '模型响应超时，请稍后再试。',
          context_overflow:
            '本次处理所需的输入、学习状态或资料超出模型预算，请缩小问题范围；若短输入仍失败，请检查当前学习状态与预算配置。',
        };
        update({
          status,
          outcome: result?.outcome ?? null,
          runtimeReason: result?.runtimeReason ?? null,
          reason,
          error: failed
            ? {
                code: failureReason ?? 'execution_failed',
                message: messages[reason ?? ''] ?? '处理未完成，已保存的消息仍可查看。',
              }
            : null,
          canRetry: safe && !nonRetryable,
        });
      } finally {
        controller.signal.removeEventListener('abort', freeze);
        this.replies?.finish(initial.taskId);
        this.active = null;
      }
    }
    const view = this.queries.task(initial.taskId);
    if (!isActiveStatus(view.task.status)) {
      observeExecution({ kind: 'task_finished', summary: view.task.status });
      this.publish({ type: 'task_finished', taskId: initial.taskId, view });
    }
  }

  async drain(): Promise<void> {
    const active = this.active;
    if (active) {
      this.replies?.freeze(active.taskId);
      active.controller.abort('user_stop');
      try {
        await active.done;
      } catch (error) {
        // A failed final storage write can reject done after finally released execution.
        // Reset may proceed only when no executor can still write the old facts.
        if (this.active !== null) {
          throw error;
        }
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = this.active;
    if (active) {
      this.replies?.freeze(active.taskId);
    }
    active?.controller.abort();
    await active?.done.catch(() => {});
  }
}
