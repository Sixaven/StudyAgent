import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadConfig } from '../../src/bootstrap/config.js';
import { openChatApi } from '../../src/bootstrap/chat/api.js';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '3000' },
    user: { type: 'string', default: 'local-user' },
    dir: { type: 'string', default: 'var/chat-api' },
  },
});
if (
  !/^\d+$/.test(values.port!) ||
  Number(values.port) < 1 ||
  Number(values.port) > 65535 ||
  !values.host!.trim() ||
  !values.dir!.trim()
) {
  throw new Error('Expected nonempty host/dir and port 1..65535');
}
const config = loadConfig({
  ...process.env,
  STUDY_DATABASE_PATH: resolve(values.dir!, 'studyagent.sqlite'),
  STUDY_RAW_FILES_PATH: resolve(values.dir!, 'raw'),
});
const api = await openChatApi({
  userId: values.user!,
  host: values.host!,
  port: Number(values.port),
  business: { config },
});
console.log(`Chat API M5 read-only: http://${values.host}:${values.port}/api/v1/chat`);
console.log(`Database: ${config.databasePath}; user: ${values.user}; model execution: disabled`);
if (api.pendingTaskId) {
  console.warn(
    `检测到遗留活跃任务 ${api.pendingTaskId}：恢复核对未实现，初始化未完成，仅开放读取。`,
  );
}
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!closing) {
      closing = true;
      void api.close().catch(() => {
        process.exitCode = 1;
      });
    }
  });
}
