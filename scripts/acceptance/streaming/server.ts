import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { openChatApi } from '../../../src/bootstrap/chat/api.js';
import { persistentSource, publishAgentFixture } from '../../support/agent/persistent-fixture.js';
import { slowStreamingEngine } from './fixture.js';

const { values } = parseArgs({
  options: {
    engine: { type: 'string', default: 'manual' },
    dir: { type: 'string' },
    port: { type: 'string', default: '3000' },
    'fail-summary': { type: 'boolean', default: false },
  },
});
if (
  !values.dir ||
  !['manual', 'langchain'].includes(values.engine!) ||
  !/^\d+$/.test(values.port!) ||
  Number(values.port) < 1 ||
  Number(values.port) > 65535
) {
  throw new Error('Specify isolated --dir, --engine manual|langchain and --port 1..65535');
}
const config = loadConfig({}, process.cwd(), resolve(values.dir));
const business = { config, sources: [persistentSource] };
const seed = openBusinessSystem(business);
try {
  if (!seed.learning.topics.list().topics.some((topic) => topic.id === 'agent-m4-topic')) {
    publishAgentFixture(seed);
  }
} finally {
  await seed.close();
}
const api = await openChatApi({
  userId: 'streaming-acceptance',
  port: Number(values.port),
  business,
  engine: slowStreamingEngine(values.engine as 'manual' | 'langchain', values['fail-summary']),
  taskTimeoutMs: 60000,
});
console.log('Slow supplier / ' + values.engine + ': http://127.0.0.1:' + values.port + '/api/v1');
console.log('Isolated database: ' + config.databasePath);
console.log('Real Agent, HTTP/SSE and SQLite; simulated supplier and teaching material.');
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void api.close();
  });
}
