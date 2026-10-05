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
): DebugHandler {
  return async (request, response, url) => {
    if (!url.pathname.startsWith('/api/v1/debug/')) {
      return false;
    }
    if (!enabled) {
      throw new DebugError(404, 'debug_disabled', '调试功能已关闭。');
    }
    if (url.pathname !== '/api/v1/debug/environment') {
      throw new DebugError(404, 'not_found', '接口不存在。');
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      throw new DebugError(405, 'method_not_allowed', '此接口只接受 GET。');
    }
    rejectQuery(url);
    response.end(JSON.stringify({ data: environment.read() }));
    return true;
  };
}
