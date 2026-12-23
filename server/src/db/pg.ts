/**
 * node-postgres adapter, used when DATABASE_URL is set (Railway).
 *
 * TLS (verified by search on 2026-12-23; see docs/DEPLOY_RAILWAY.md for the sources):
 *  - Railway's own Postgres documentation says the service uses an "SSL-enabled Postgres image" but does not say how a
 *    client should connect. Railway community threads report that clients inside the project (host
 *    postgres.railway.internal) and through the public proxy meet a self-signed certificate, and that the common
 *    working setting is `ssl: { rejectUnauthorized: false }` (encrypted, server identity not checked).
 *  - node-postgres overwrites an `ssl` option with the `sslmode` found in a connection string, so this module removes
 *    `sslmode` (and friends) from the URL and decides by itself.
 * DATABASE_SSL therefore has four modes:
 *    auto     (default) a local host stays plain; otherwise try TLS without certificate verification, and fall back to
 *             plain only when the server answers that it has no SSL. An explicit `sslmode=` in the URL is honoured.
 *    disable  never use TLS.
 *    require  TLS, certificate not verified (what Railway's self-signed certificate needs).
 *    verify   TLS with full certificate verification; DATABASE_CA_CERT may hold the CA in PEM form.
 */

import pg from 'pg';
import type { DatabaseSslMode } from '../config';
import type { Db, Queryable, QueryResult } from './types';

export interface PgOptions {
  connectionString: string;
  ssl: DatabaseSslMode;
  caCert?: string | undefined;
  /** Pool size. Railway's smallest Postgres allows 100 connections; a hobby service needs few. */
  max?: number;
  onError?: (err: Error) => void;
}

type SslSetting = false | { rejectUnauthorized: boolean; ca?: string };

const SSL_PARAMS = ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat'];

/** Splits a connection string into the URL without TLS parameters and the sslmode it carried. */
export function splitSslParams(connectionString: string): { url: string; sslmode: string | undefined; host: string } {
  const u = new URL(connectionString);
  const sslmode = u.searchParams.get('sslmode') ?? undefined;
  for (const p of SSL_PARAMS) u.searchParams.delete(p);
  return { url: u.toString(), sslmode, host: u.hostname };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function resolveSsl(mode: DatabaseSslMode, sslmode: string | undefined, host: string, caCert?: string): { setting: SslSetting; canFallBack: boolean } {
  const verify: SslSetting = { rejectUnauthorized: true, ...(caCert ? { ca: caCert } : {}) };
  const encrypt: SslSetting = { rejectUnauthorized: false };
  if (mode === 'disable') return { setting: false, canFallBack: false };
  if (mode === 'require') return { setting: encrypt, canFallBack: false };
  if (mode === 'verify') return { setting: verify, canFallBack: false };
  // auto
  if (sslmode === 'disable') return { setting: false, canFallBack: false };
  if (sslmode === 'verify-full' || sslmode === 'verify-ca') return { setting: verify, canFallBack: false };
  if (sslmode === 'require') return { setting: encrypt, canFallBack: false };
  if (LOCAL_HOSTS.has(host.toLowerCase())) return { setting: false, canFallBack: false };
  return { setting: encrypt, canFallBack: true }; // prefer / allow / nothing given
}

function wrapClient(q: pg.Pool | pg.PoolClient): Queryable {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
      const res = await q.query(sql, [...params]);
      return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
    },
    async exec(sql: string): Promise<void> {
      await q.query(sql); // no parameters: the simple protocol accepts several statements
    },
  };
}

function openPool(url: string, ssl: SslSetting, max: number, onError?: (e: Error) => void): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    ssl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  });
  // An error on an idle client would otherwise crash the process with an unhandled 'error' event.
  pool.on('error', (err) => onError?.(err));
  return pool;
}

export async function createPgDb(opts: PgOptions): Promise<Db> {
  const { url, sslmode, host } = splitSslParams(opts.connectionString);
  const { setting, canFallBack } = resolveSsl(opts.ssl, sslmode, host, opts.caCert);
  const max = opts.max ?? 10;

  let pool = openPool(url, setting, max, opts.onError);
  try {
    await pool.query('select 1');
  } catch (err) {
    if (canFallBack && /does not support ssl/i.test((err as Error).message)) {
      await pool.end().catch(() => undefined);
      pool = openPool(url, false, max, opts.onError);
      await pool.query('select 1');
    } else {
      await pool.end().catch(() => undefined);
      throw err;
    }
  }
  const live = pool;
  const root = wrapClient(live);
  return {
    kind: 'pg',
    query: root.query,
    exec: root.exec,
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await live.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const out = await fn(wrapClient(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true; // the connection is unusable: tell the pool to discard it
        }
        throw err;
      } finally {
        client.release(broken ? true : undefined);
      }
    },
    close: () => live.end(),
  };
}
