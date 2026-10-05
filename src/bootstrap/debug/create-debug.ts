import { DebugResetService } from '../../application/debug/services/reset.js';
import type { DebugResetUnit, DebugExecutionBarrier } from '../../application/debug/ports/reset.js';
import { DebugLearningContextService } from '../../application/debug/services/learning-context.js';
import type { CurrentLearningReadPort } from '../../application/debug/ports/queries.js';
import { MemoryTraceStore } from '../../infrastructure/debug/memory-trace-store.js';
import { createEventProjection } from '../../infrastructure/debug/event-projection.js';
import { DebugTraceService } from '../../application/debug/services/trace.js';
import type { ChatQueries } from '../../application/chat/services/queries.js';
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
  const store = new MemoryTraceStore(config);
  const observer = config.enabled
    ? createEventProjection(
        store,
        environment.read().serverInstanceId,
        startup.model,
        config.maxModelPreviewBytes,
      )
    : undefined;
  return {
    environment,
    store,
    observer,
    reset(
      unit: DebugResetUnit,
      barrier: DebugExecutionBarrier,
      clearCache: (oldChatId: string) => void,
    ) {
      return new DebugResetService(unit, barrier, clearCache);
    },
    handler(
      queries: ChatQueries,
      userId: string,
      currentLearning: CurrentLearningReadPort,
      reset: DebugResetService,
    ) {
      return createDebugRoutes(
        config.enabled,
        environment,
        new DebugTraceService(
          queries,
          store,
          userId,
          environment.read().serverInstanceId,
          config.maxEventPageBytes,
          startup.serviceMode !== 'read',
        ),
        new DebugLearningContextService(currentLearning),
        reset,
      );
    },
  };
}
