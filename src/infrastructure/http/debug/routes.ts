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
): DebugHandler {
  return async (request, response, url) => {
    if (!url.pathname.startsWith('/api/v1/debug/')) {
      return false;
    }
    if (!enabled) {
      throw new DebugError(404, 'debug_disabled', '调试功能已关闭。');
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
