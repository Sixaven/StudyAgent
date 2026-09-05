import { loadConfig } from '../src/bootstrap/config.js';
import { SqliteDatabase } from '../src/infrastructure/sqlite/database.js';
import { migrate } from '../src/infrastructure/sqlite/migrations.js';
const config = loadConfig();
const db = new SqliteDatabase(config.databasePath, config.sqliteBusyTimeoutMs);
try { console.log(JSON.stringify({ database: config.databasePath, appliedMigrations: migrate(db), status: 'ready' })); }
finally { db.close(); }
