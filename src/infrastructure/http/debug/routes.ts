import type { DebugResetService } from '../../../application/debug/services/reset.js';
import { readBody } from '../chat/server.js';
import { resetInput, receiptId } from './validation.js';
import type { DebugLearningContextService } from '../../../application/debug/services/learning-context.js';
import type { DebugTraceService } from '../../../application/debug/services/trace.js';
import { pageInteger } from './validation.js';
import { rejectQuery } from './validation.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DebugError } from '../../../application/debug/contracts/reset.js';
import type { DebugEnvironmentService } from '../../../application/debug/services/environment.js';
export type DebugHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) => Promise<boolean>;
export function createDebugRoutes(
  enabled: boolean,
  environment: DebugEnvironmentService,
  trace?: DebugTraceService,
  learning?: DebugLearningContextService,
  reset?: DebugResetService,
): DebugHandler {
  return async (request, response, url) => {
    if (!url.pathname.startsWith('/api/v1/debug/')) {
      return false;
    }
    if (!enabled) {
      throw new DebugError(404, 'debug_disabled', '调试功能已关闭。');
    }
    const resetPath = url.pathname === '/api/v1/debug/reset-learning';
    const receiptMatch = /^\/api\/v1\/debug\/reset-learning\/requests\/([^/]+)$/.exec(url.pathname);
    if (resetPath || receiptMatch) {
      rejectQuery(url);
      const method = resetPath ? 'POST' : 'GET';
      if (request.method !== method) {
        response.setHeader('Allow', method);
        throw new DebugError(405, 'method_not_allowed', '请求方法无效。');
      }
      const data = resetPath
        ? await reset!.wait(resetInput(await readBody(request)))
        : reset!.lookup(receiptId(decodeURIComponent(receiptMatch![1]!)));
      response.statusCode = data.status === 'running' ? 202 : 200;
      response.end(JSON.stringify({ data }));
      return true;
    }
    const taskMatch =
      /^\/api\/v1\/debug\/tasks\/([^/]+)(?:\/(events)|\/model-calls\/([^/]+))?$/.exec(url.pathname);
    if (
      url.pathname !== '/api/v1/debug/environment' &&
      url.pathname !== '/api/v1/debug/learning-context' &&
      !taskMatch
    ) {
      throw new DebugError(404, 'not_found', '接口不存在。');
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      throw new DebugError(405, 'method_not_allowed', '此接口只接受 GET。');
    }
    rejectQuery(url, taskMatch?.[2] ? ['after', 'limit'] : []);
    let data: unknown =
      url.pathname === '/api/v1/debug/learning-context' ? learning!.read() : environment.read();
    if (taskMatch && trace) {
      const id = decodeURIComponent(taskMatch[1]!);
      if (taskMatch[2]) {
        data = trace.events(
          id,
          pageInteger(url, 'after', 0, Number.MAX_SAFE_INTEGER),
          pageInteger(url, 'limit', 50, 100),
        );
      } else if (taskMatch[3]) {
        data = trace.modelCall(id, decodeURIComponent(taskMatch[3]));
      } else {
        data = trace.task(id === 'latest' ? undefined : id);
      }
    }
    response.end(JSON.stringify({ data }));
    return true;
  };
}
