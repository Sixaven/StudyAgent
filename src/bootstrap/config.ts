import { resolve } from 'node:path';

export interface AppConfig {
  readonly databasePath: string;
  readonly rawFilesPath: string;
  readonly sqliteBusyTimeoutMs: number;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  directory?: string,
): AppConfig {
  const timeout = env['STUDY_SQLITE_BUSY_TIMEOUT_MS'] ?? '5000';

  if (!/^\d+$/.test(timeout) || !Number.isSafeInteger(Number(timeout)) || Number(timeout) > 60000) {
    throw new Error('Invalid SQLite timeout: expected integer 0..60000');
  }

  if (directory !== undefined && !directory.trim()) {
    throw new Error('Storage directory must not be empty');
  }

  const db =
    directory === undefined
      ? (env['STUDY_DATABASE_PATH'] ?? 'var/studyagent.sqlite')
      : resolve(cwd, directory, 'studyagent.sqlite');
  const raw =
    directory === undefined
      ? (env['STUDY_RAW_FILES_PATH'] ?? 'var/raw')
      : resolve(cwd, directory, 'raw');

  if (!db.trim() || !raw.trim()) {
    throw new Error('Storage paths must not be empty');
  }

  return Object.freeze({
    databasePath: db === ':memory:' ? db : resolve(cwd, db),
    rawFilesPath: resolve(cwd, raw),
    sqliteBusyTimeoutMs: Number(timeout),
  });
}
