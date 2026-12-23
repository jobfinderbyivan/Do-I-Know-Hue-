import type { ServerConfig } from '../config';
import { createPgDb } from './pg';
import { createPgliteDb } from './pglite';
import type { Db } from './types';

export type { Db, Queryable, QueryResult } from './types';
export { isUniqueViolation } from './types';
export { migrate, resolveMigrationsDir } from './migrate';
export { createPgliteDb } from './pglite';
export { createPgDb } from './pg';

/** node-postgres when DATABASE_URL is set, otherwise PGlite (a directory, or memory when `pgliteDir` is undefined). */
export function createDb(config: Pick<ServerConfig, 'databaseUrl' | 'databaseSsl' | 'databaseCaCert' | 'pgliteDir'>, onError?: (e: Error) => void): Promise<Db> {
  if (config.databaseUrl) {
    return createPgDb({ connectionString: config.databaseUrl, ssl: config.databaseSsl, caCert: config.databaseCaCert, ...(onError ? { onError } : {}) });
  }
  return createPgliteDb(config.pgliteDir);
}
