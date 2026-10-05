import { randomUUID } from 'node:crypto';
import type { DebugEnvironment } from '../../application/debug/contracts/environment.js';
import { DebugEnvironmentService } from '../../application/debug/services/environment.js';
import { createDebugRoutes } from '../../infrastructure/http/debug/routes.js';
import type { DebugConfig } from './config.js';
export function createDebug(
  config: DebugConfig,
  startup: Pick<DebugEnvironment, 'serviceMode' | 'engine' | 'model'>,
) {
  const environment = new DebugEnvironmentService({
    ...startup,
    protocolVersion: '0.4',
    debugProtocolVersion: '1.0',
    serverInstanceId: randomUUID(),
    debugEnabled: true,
    capabilities: {
      environment: true,
      execution: startup.serviceMode !== 'read',
      learningContext: true,
      resetLearning: true,
    },
  });
  return { environment, handler: createDebugRoutes(config.enabled, environment) };
}
