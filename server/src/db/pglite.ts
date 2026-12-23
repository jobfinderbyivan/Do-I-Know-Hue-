/**
 * PGlite adapter (WebAssembly PostgreSQL): a directory on disk for local development, in memory for tests.
 * It is a real PostgreSQL engine, so the same SQL and the same migrations run as on Railway.
 */

import type { Db, Queryable, QueryResult } from './types';

type PgliteQuerier = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number; command?: string }>;
  exec(sql: string): Promise<unknown>;
};

function wrap(q: PgliteQuerier): Queryable {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
      const res = await q.query<T>(sql, [...params]);
      // PGlite reports affectedRows = 0 for a SELECT; node-postgres reports the number of rows returned.
      const isSelect = res.command === 'SELECT' || res.command === undefined;
      return { rows: res.rows, rowCount: isSelect ? res.rows.length : (res.affectedRows ?? res.rows.length) };
    },
    async exec(sql: string): Promise<void> {
      await q.exec(sql);
    },
  };
}

/** @param dataDir directory for persistent data; undefined opens an in-memory database (tests). */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  // Imported lazily so a production process that uses node-postgres never loads the WebAssembly engine.
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = await PGlite.create(dataDir);
  const root = wrap(pg as unknown as PgliteQuerier);
  return {
    kind: 'pglite',
    query: root.query,
    exec: root.exec,
    // PGlite runs one query at a time; its transaction() holds the lock, so other requests queue behind it.
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx as unknown as PgliteQuerier))),
    close: () => pg.close(),
  };
}
