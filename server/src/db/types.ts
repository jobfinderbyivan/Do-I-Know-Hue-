/**
 * The database adapter interface (docs/DECISIONS.md section 9): `query`, `transaction`, `close`, plus `exec` for
 * multi-statement scripts (migrations). Two implementations run the SAME SQL: node-postgres (db/pg.ts) for Railway
 * and PGlite (db/pglite.ts) for local development and tests.
 *
 * Rules for the SQL in this server, so both engines agree:
 *  - Cast counts to int (`count(*)::int`): node-postgres returns bigint as a string, PGlite as a number.
 *  - Pass JSON as a string with an explicit `::jsonb`, never as an object or array (node-postgres turns arrays into
 *    Postgres arrays).
 *  - Read `date` columns as text (`col::text`): node-postgres would turn them into local-time Date objects.
 *  - bytea comes back as Buffer (node-postgres) or Uint8Array (PGlite); wrap it with Buffer.from().
 */

export interface QueryResult<T> {
  rows: T[];
  /** Rows returned by a SELECT, rows changed by INSERT, UPDATE or DELETE. */
  rowCount: number;
}

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>>;
  /** Runs one or more statements without parameters (migrations). */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  readonly kind: 'pg' | 'pglite';
  /** Runs `fn` in one transaction: COMMIT when it resolves, ROLLBACK when it throws. Use the `tx` argument inside. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** True for a PostgreSQL unique-violation error (SQLSTATE 23505); `constraint` names the index when the driver gives it. */
export function isUniqueViolation(err: unknown): { constraint: string | undefined } | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { code?: unknown; constraint?: unknown };
  return e.code === '23505' ? { constraint: typeof e.constraint === 'string' ? e.constraint : undefined } : null;
}
