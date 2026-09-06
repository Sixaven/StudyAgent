import { createServer } from 'node:http';
import { BusinessError } from '../../../business/shared/contracts.js';
import { ChatApiError } from '../../../application/chat/contracts.js';
import type { ChatQueries } from '../../../application/chat/services/queries.js';
import { decodeCursor, pageDto, taskDto } from './dto.js';

export function createChatServer(queries: ChatQueries) {
  return createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(path);
      const requestMatch = /^\/api\/v1\/chat\/requests\/([^/]+)$/.exec(path);
      const isMessages = path === '/api/v1/chat/messages';
      if (path !== '/api/v1/chat' && !isMessages && !taskMatch && !requestMatch) {
        throw new ChatApiError(404, 'not_found', '接口不存在。');
      }
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET');
        throw new ChatApiError(405, 'method_not_allowed', 'M5 仅开放读取接口。');
      }
      for (const key of url.searchParams.keys()) {
        if (
          !isMessages ||
          !['before', 'limit'].includes(key) ||
          url.searchParams.getAll(key).length !== 1
        ) {
          throw new ChatApiError(400, 'invalid_input', '查询参数无效。');
        }
      }
      let data: unknown;
      if (path === '/api/v1/chat') {
        const view = queries.chat();
        data = {
          chatId: view.chatId,
          ...pageDto(view.chatId, view.page),
          activeTask: taskDto(view.activeTask),
          latestTask: taskDto(view.latestTask),
        };
      } else if (isMessages) {
        const rawLimit = url.searchParams.get('limit') ?? '50';
        if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) {
          throw new ChatApiError(400, 'invalid_input', 'limit 必须是 1 至 100 的整数。');
        }
        const view = queries.messages(
          decodeCursor(url.searchParams.get('before')),
          Number(rawLimit),
        );
        data = pageDto(view.chatId, view.page);
      } else if (taskMatch) {
        data = taskDto(queries.task(decodeURIComponent(taskMatch[1]!)));
      } else {
        const result = queries.request(decodeURIComponent(requestMatch![1]!));
        data = { ...result, task: taskDto(result.task) };
      }
      response.end(JSON.stringify({ data }));
    } catch (error) {
      let failure = new ChatApiError(500, 'internal_error', '服务暂时无法完成查询。');
      if (error instanceof ChatApiError) {
        failure = error;
      } else if (error instanceof URIError) {
        failure = new ChatApiError(400, 'invalid_input', '路径编码无效。');
      } else if (error instanceof BusinessError) {
        const status = {
          invalid_input: 400,
          not_found: 404,
          conflict: 409,
          not_allowed: 409,
          unavailable: 503,
          internal_error: 500,
        }[error.code];
        failure = new ChatApiError(status, error.code, '无法读取当前聊天数据。');
      }
      response.statusCode = failure.statusCode;
      response.end(
        JSON.stringify({
          error: {
            code: failure.code,
            message: failure.message,
            ...(failure.details ? { details: failure.details } : {}),
          },
        }),
      );
    }
  });
}
