import type { DebugHandler } from '../debug/routes.js';
import { createServer, type IncomingMessage } from 'node:http';
import { BusinessError } from '../../../business/shared/contracts.js';
import { ChatApiError } from '../../../application/chat/contracts.js';
import type { ChatQueries } from '../../../application/chat/services/queries.js';
import { decodeCursor, pageDto, taskDto, messageDto } from './dto.js';
import type { ChatAcceptance } from '../../../application/chat/services/acceptance.js';
import type { ChatEvents } from './events.js';
import type { ChatLifecycle } from '../../../application/chat/services/lifecycle.js';

export async function readBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    throw new ChatApiError(400, 'invalid_input', '需要 application/json 正文。');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > 32_768) {
      throw new ChatApiError(413, 'invalid_input', '请求正文过大。');
    }
    chunks.push(bytes);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ChatApiError(400, 'invalid_input', 'JSON 正文无效。');
  }
}

export function createChatServer(
  queries: ChatQueries,
  services?: { acceptance: ChatAcceptance; events: ChatEvents; lifecycle?: ChatLifecycle },
  debug?: DebugHandler,
) {
  return createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (await debug?.(request, response, url)) {
        return;
      }
      const path = url.pathname;
      const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(path);
      const requestMatch = /^\/api\/v1\/chat\/requests\/([^/]+)$/.exec(path);
      const eventsMatch = /^\/api\/v1\/tasks\/([^/]+)\/events$/.exec(path);
      const controlMatch = /^\/api\/v1\/tasks\/([^/]+)\/(stop|retry)$/.exec(path);
      const isMessages = path === '/api/v1/chat/messages';
      if (
        path !== '/api/v1/chat' &&
        !isMessages &&
        !taskMatch &&
        !requestMatch &&
        !(controlMatch && services?.lifecycle) &&
        !(eventsMatch && services)
      ) {
        throw new ChatApiError(404, 'not_found', '接口不存在。');
      }
      if (controlMatch && services?.lifecycle) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          throw new ChatApiError(405, 'method_not_allowed', '此接口只接受 POST。');
        }
        if (url.search) {
          throw new ChatApiError(400, 'invalid_input', '控制接口不接受查询参数。');
        }
        const id = decodeURIComponent(controlMatch[1]!);
        const body = await readBody(request);
        const result =
          controlMatch[2] === 'stop'
            ? services.lifecycle.stop(id, body)
            : services.lifecycle.retry(id, body);
        response.statusCode = result.statusCode;
        response.end(JSON.stringify({ data: taskDto(result.view) }));
        return;
      }
      if (request.method === 'POST' && isMessages && services) {
        if (url.search) {
          throw new ChatApiError(400, 'invalid_input', '发送接口不接受查询参数。');
        }
        const accepted = services.acceptance.accept(await readBody(request));
        response.statusCode = accepted.replay ? 200 : 202;
        response.end(
          JSON.stringify({
            data: { userMessage: messageDto(accepted.userMessage), task: taskDto(accepted.view) },
          }),
        );
        return;
      }
      if (request.method !== 'GET') {
        response.setHeader('Allow', isMessages && services ? 'GET, POST' : 'GET');
        throw new ChatApiError(405, 'method_not_allowed', '此接口不支持该请求方法。');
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
      if (eventsMatch && services) {
        services.events.subscribe(decodeURIComponent(eventsMatch[1]!), response, queries);
        return;
      } else if (path === '/api/v1/chat') {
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
        failure = new ChatApiError(status, error.code, '无法处理当前聊天数据。');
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
