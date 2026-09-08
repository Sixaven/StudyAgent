import { loadConfig } from '../../src/bootstrap/config.js';
import { SqliteDatabase } from '../../src/infrastructure/sqlite/connection/database.js';
import { migrate } from '../../src/infrastructure/sqlite/connection/migrations.js';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { dir: { type: 'string' } } });
const config = loadConfig(process.env, process.cwd(), values.dir);
console.error(`Database: ${config.databasePath}; raw files: ${config.rawFilesPath}`);
const db = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);

try {
  console.log(
    JSON.stringify({
      database: config.databasePath,
      appliedMigrations: migrate(db),
      status: 'ready',
    }),
  );
} finally {
  db.close();
}
