import { parentPort, workerData } from 'node:worker_threads';
import { openBusiness } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';

const { path, sessionId, index } = workerData as {
  path: string;
  sessionId: string;
  index: number;
};
const app = openBusiness({
  config: loadConfig({
    STUDY_DATABASE_PATH: path,
  }),
});

try {
  parentPort?.postMessage(
    app.completion.complete({
      userId: 'user',
      sessionId,
      operationId: `worker-${index}`,
    }),
  );
} finally {
  app.close();
}
