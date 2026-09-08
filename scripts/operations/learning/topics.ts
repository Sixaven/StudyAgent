import { parseArgs } from 'node:util';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { openBusiness } from '../../../src/bootstrap/business.js';
import { loadTopicCatalog, prepareTopicCatalog } from '../../../src/bootstrap/learning/catalog.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string' },
    config: { type: 'string' },
    update: { type: 'boolean', default: false },
    after: { type: 'string' },
    limit: { type: 'string', default: '20' },
  },
});
const mode = positionals[0] ?? 'list';
if (
  positionals.length > 1 ||
  !['list', 'prepare'].includes(mode) ||
  (mode === 'list' && (values.update || values.config !== undefined)) ||
  (mode === 'prepare' && (values.after !== undefined || values.limit !== '20')) ||
  !/^\d+$/.test(values.limit!)
) {
  throw new Error(
    'Usage: topics [list|prepare] [--dir PATH] [--config PATH --update] [--after ID --limit 20]',
  );
}
const catalog = mode === 'prepare' ? loadTopicCatalog(values.config) : null;
const config = loadConfig(process.env, process.cwd(), values.dir);
console.error(`Database: ${config.databasePath}; raw files: ${config.rawFilesPath}`);
const app = openBusiness({ config });
try {
  const result = catalog
    ? prepareTopicCatalog(app.topics, catalog, values.update)
    : app.topics.list({
        limit: Number(values.limit),
        ...(values.after !== undefined ? { afterId: values.after } : {}),
      });
  console.log(JSON.stringify(result, null, 2));
} finally {
  app.close();
}
