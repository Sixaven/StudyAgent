import { parseArgs } from 'node:util';
import { loadConfig } from '../../../src/bootstrap/config.js';
import { loadSources } from '../../../src/bootstrap/ingestion.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import {
  checkCoverage,
  hasCoverageGaps,
  loadCoverage,
} from '../../../src/bootstrap/learning/coverage.js';

const { values } = parseArgs({
  options: { dir: { type: 'string' }, config: { type: 'string' }, sources: { type: 'string' } },
});
const config = loadConfig(process.env, process.cwd(), values.dir);
const sources = loadSources(values.sources);
const entries = loadCoverage(sources, values.config);
console.error(`Database: ${config.databasePath}; raw files: ${config.rawFilesPath}`);
const system = openBusinessSystem({ config, sources });
try {
  const report = checkCoverage(
    {
      topics: system.learning.topics,
      history: system.management.history,
      query: system.knowledge.query,
    },
    entries,
  );
  console.log(
    JSON.stringify(
      {
        databasePath: config.databasePath,
        report,
        note: '检索命中仍需人工核对核心要点，不代表教学覆盖通过。',
      },
      null,
      2,
    ),
  );
  if (hasCoverageGaps(report)) {
    process.exitCode = 1;
  }
} finally {
  await system.close();
}
