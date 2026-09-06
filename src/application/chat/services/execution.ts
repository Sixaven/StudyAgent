import {
  isActiveStatus,
  type ExternalTask,
  type ResolvedChatAction,
  type TaskOutcome,
} from '../contracts.js';
import type { ChatObserver, ChatReadUnit } from '../ports.js';
import type { ChatQueries } from './queries.js';
import type { ChatRecovery } from './lifecycle.js';

export interface ExecutionHooks {
  resolved(action: ResolvedChatAction): void;
  session(sessionId: string): void;
  runtime(taskId: string): void;
  progress(phase: 'processing' | 'searching' | 'saving'): void;
  saved(): void;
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
  ) {}

  get writable(): boolean {
    return !this.closing;
  }

  dispatch = (task: ExternalTask, text: string, sessionId: string | null): void => {
    const controller = new AbortController();
    // The microtask starts only after acceptance committed and reserved this slot.
    const done = Promise.resolve().then(() => this.execute(task, text, sessionId, controller));
    this.active = { taskId: task.taskId, controller, done };
    // A storage failure can leave a durable running record for startup recovery.
    // Never repeat the accepted input or produce an unhandled rejection.
    void done.catch(() => {});
  };

  stop(taskId: string): void {
    if (this.active?.taskId === taskId) {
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
    const saved = () => {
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
        return { task: next, fresh };
      });
      for (const message of view.fresh) {
        this.publish({
          type: 'message_saved',
          taskId: initial.taskId,
          message,
          taskRevision: view.task.revision,
        });
      }
    };
    const hooks: ExecutionHooks = {
      resolved: (action) => {
        update({ action });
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
    };
    let result: ChatRunResult | undefined;
    let failure = false;
    try {
      hooks.progress('processing');
      result = await this.run(initial, text, sessionId, hooks, controller.signal);
    } catch {
      failure = true;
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
          reason = result?.runtimeReason ?? 'execution_error';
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
        update({
          status,
          outcome: result?.outcome ?? null,
          runtimeReason: result?.runtimeReason ?? null,
          reason,
          error: failed
            ? { code: 'execution_failed', message: '处理未完成，已保存的消息仍可查看。' }
            : null,
          canRetry: safe,
        });
      } finally {
        this.active = null;
      }
    }
    const view = this.queries.task(initial.taskId);
    if (!isActiveStatus(view.task.status)) {
      this.publish({ type: 'task_finished', taskId: initial.taskId, view });
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = this.active;
    active?.controller.abort();
    await active?.done.catch(() => {});
  }
}
