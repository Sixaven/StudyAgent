import { ChatApiError, isActiveStatus, type ExternalTask } from '../contracts.js';
import type { ChatReadUnit, ChatReadWork, TaskView } from '../ports.js';
import type { ReplyStreams } from '../streaming/reply-streams.js';

function snapshot(
  work: ChatReadWork,
  task: ExternalTask | null,
  replies?: Pick<ReplyStreams, 'snapshot'>,
): TaskView | null {
  if (!task) {
    return null;
  }
  const artifacts = work.getArtifacts(task, task.taskId);
  const messages = new Map(artifacts.messages.map((message) => [message.id, message]));
  const stream = isActiveStatus(task.status)
    ? (replies?.snapshot(task.taskId) ?? { streamRevision: 0, previews: [] })
    : { streamRevision: 0, previews: [] };
  return {
    task,
    savedMessages: [...messages.values()].sort((a, b) => a.sequence - b.sequence),
    ...stream,
  };
}

export class ChatQueries {
  constructor(
    private readonly unit: ChatReadUnit,
    private readonly userId: string,
    private readonly replies?: Pick<ReplyStreams, 'snapshot'>,
  ) {}

  chat() {
    return this.unit.run((work) => {
      const chat = work.getOrCreateChat(this.userId);
      const scope = { userId: this.userId, chatId: chat.id };
      const pointer = work.tasks.getPointer(scope);
      return {
        chatId: chat.id,
        page: work.getMessages(scope, undefined, 50),
        activeTask: snapshot(work, work.tasks.getActiveTask(scope), this.replies),
        latestTask: snapshot(
          work,
          pointer.latestTaskId ? work.tasks.getTask(scope, pointer.latestTaskId) : null,
          this.replies,
        ),
      };
    });
  }

  messages(cursor: { chatId: string; beforeSequence: number } | undefined, limit: number) {
    return this.unit.run((work) => {
      const chat = work.getOrCreateChat(this.userId);
      if (cursor && cursor.chatId !== chat.id) {
        throw new ChatApiError(400, 'invalid_input', '分页游标不属于当前聊天。');
      }
      return {
        chatId: chat.id,
        page: work.getMessages(
          { userId: this.userId, chatId: chat.id },
          cursor?.beforeSequence,
          limit,
        ),
      };
    });
  }

  task(taskId: string) {
    return this.unit.run((work) => {
      const chat = work.getOrCreateChat(this.userId);
      const result = snapshot(
        work,
        work.tasks.getTask({ userId: this.userId, chatId: chat.id }, taskId),
        this.replies,
      );
      if (!result) {
        throw new ChatApiError(404, 'not_found', '任务不存在。');
      }
      return result;
    });
  }

  request(requestId: string) {
    return this.unit.run((work) => {
      const chat = work.getOrCreateChat(this.userId);
      const scope = { userId: this.userId, chatId: chat.id };
      const request = work.tasks.getRequest(scope, requestId);
      if (!request) {
        throw new ChatApiError(404, 'not_found', '请求不存在。');
      }
      const task = snapshot(work, work.tasks.getTask(scope, request.taskId), this.replies);
      if (!task) {
        throw new ChatApiError(503, 'unavailable', '任务记录暂不可用。');
      }
      return { requestId, kind: request.kind, task };
    });
  }
}
