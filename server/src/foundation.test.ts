import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';
import { createPgliteDb, migrate } from './db';
import { resolveSsl, splitSslParams } from './db/pg';
import type { Db } from './db/types';
import { MIGRATIONS_DIR, rowCounts } from './test-helpers';

describe('configuration (DECISIONS section 9, "Environment variables")', () => {
  const good = { NODE_ENV: 'production', DATABASE_URL: 'postgres://u:p@h:5432/d', BADGE_SIGNING_KEY: '0123456789abcdef'.repeat(4) };

  it('refuses to start in production without DATABASE_URL and BADGE_SIGNING_KEY, with a clear message for each', () => {
    let msg = '';
    try {
      loadConfig({ NODE_ENV: 'production' });
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/Refusing to start in production/);
    expect(msg).toMatch(/DATABASE_URL is not set/);
    expect(msg).toMatch(/BADGE_SIGNING_KEY is not set/);
    expect(msg).toMatch(/openssl rand -hex 32/);
    expect(() => loadConfig({ ...good, DATABASE_URL: '' })).toThrow(/DATABASE_URL is not set/);
    expect(() => loadConfig({ ...good, BADGE_SIGNING_KEY: undefined })).toThrow(/BADGE_SIGNING_KEY is not set/);
    expect(() => loadConfig({ ...good, BADGE_SIGNING_KEY: 'short' })).toThrow(/too short/);
  });

  it('treats anything but an explicit development or test run as production, and every Railway deployment too', () => {
    // A misspelt NODE_ENV must not start on throwaway storage with a random signing key.
    expect(() => loadConfig({ NODE_ENV: 'Production' })).toThrow(/Refusing to start in production/);
    expect(() => loadConfig({ NODE_ENV: 'prod' })).toThrow(/DATABASE_URL is not set/);
    expect(() => loadConfig({ NODE_ENV: 'staging' })).toThrow(/BADGE_SIGNING_KEY is not set/);
    expect(() => loadConfig({ RAILWAY_PROJECT_ID: 'abc' })).toThrow(/Refusing to start in production/); // NODE_ENV unset
    expect(loadConfig({ NODE_ENV: 'development' }).production).toBe(false);
    expect(loadConfig({ NODE_ENV: 'test' }).production).toBe(false);
    expect(loadConfig({}).production).toBe(false);
  });

  it('refuses a signing key that is long enough but patterned', () => {
    expect(() => loadConfig({ ...good, BADGE_SIGNING_KEY: 'k'.repeat(64) })).toThrow(/guessable/);
    expect(() => loadConfig({ ...good, BADGE_SIGNING_KEY: 'ab'.repeat(20) })).toThrow(/guessable/);
    expect(() => loadConfig({ ...good, BADGE_SIGNING_KEY: '0123456789abcdef'.repeat(2) })).not.toThrow();
  });

  it('accepts a complete production environment and reads PORT, and binds 0.0.0.0 by default', () => {
    const c = loadConfig({ ...good, PORT: '3000' }, '/app');
    expect(c).toMatchObject({ production: true, port: 3000, host: '0.0.0.0', databaseUrl: good.DATABASE_URL, signingKeyGenerated: false, staticDir: '/app/dist/web' });
    expect(loadConfig({ ...good, STATIC_DIR: '/srv/web' }, '/app').staticDir).toBe('/srv/web');
  });

  it('development: PGlite in .pglite/, a random signing key per boot, port 8787', () => {
    const a = loadConfig({}, '/work');
    const b = loadConfig({}, '/work');
    expect(a).toMatchObject({ production: false, port: 8787, databaseUrl: undefined, pgliteDir: '/work/.pglite', signingKeyGenerated: true });
    expect(a.signingKey).toHaveLength(64);
    expect(a.signingKey).not.toBe(b.signingKey);
    expect(loadConfig({ PGLITE_DIR: 'memory' }).pgliteDir).toBeUndefined();
  });

  it('rejects nonsense values instead of guessing', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ DATABASE_SSL: 'maybe' })).toThrow(/DATABASE_SSL/);
    expect(() => loadConfig({ TRUST_PROXY: 'lots' })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ PUBLIC_URL: 'hue.example.com/path' })).toThrow(/PUBLIC_URL/);
    expect(loadConfig({ TRUST_PROXY: '1' }).trustProxy).toBe(1);
  });
});

describe('node-postgres TLS decisions', () => {
  it('removes sslmode and friends from the URL (node-postgres would let them overwrite the ssl option)', () => {
    const r = splitSslParams('postgresql://u:p@postgres.railway.internal:5432/railway?sslmode=require&application_name=hue&sslrootcert=x');
    expect(r.sslmode).toBe('require');
    expect(r.host).toBe('postgres.railway.internal');
    expect(r.url).toContain('application_name=hue');
    expect(r.url).not.toMatch(/ssl/i);
  });
  it('auto: local stays plain, remote encrypts without verifying and may fall back, explicit modes win', () => {
    expect(resolveSsl('auto', undefined, 'localhost')).toEqual({ setting: false, canFallBack: false });
    expect(resolveSsl('auto', undefined, 'postgres.railway.internal')).toEqual({ setting: { rejectUnauthorized: false }, canFallBack: true });
    expect(resolveSsl('auto', 'disable', 'db.example.com').setting).toBe(false);
    expect(resolveSsl('auto', 'verify-full', 'db.example.com', 'PEM').setting).toEqual({ rejectUnauthorized: true, ca: 'PEM' });
    expect(resolveSsl('disable', 'require', 'x').setting).toBe(false);
    expect(resolveSsl('require', undefined, 'localhost').setting).toEqual({ rejectUnauthorized: false });
    expect(resolveSsl('verify', undefined, 'x').setting).toEqual({ rejectUnauthorized: true });
  });
});

describe('PGlite adapter and migrations', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createPgliteDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it('applies the migrations once, records them with a checksum, and a second run applies nothing', async () => {
    const first = await migrate(db, MIGRATIONS_DIR);
    expect(first.applied).toEqual(['001_init.sql']);
    const second = await migrate(db, MIGRATIONS_DIR);
    expect(second).toEqual({ applied: [], alreadyApplied: 1 });
    const rows = (await db.query<{ version: string; name: string; checksum: string }>('select version, name, checksum from schema_migrations')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: '001', name: '001_init.sql' });
    expect(rows[0]!.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(await rowCounts(db)).sort()).toEqual(['badges', 'progress', 'schema_migrations', 'stats', 'users']);
  });

  it('refuses an applied migration that was edited afterwards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hue-mig-'));
    try {
      writeFileSync(join(dir, '001_init.sql'), 'select 1;');
      await expect(migrate(db, dir)).rejects.toThrow(/was changed after it was applied/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls a failing migration back completely (nothing half applied, nothing recorded)', async () => {
    const fresh = await createPgliteDb();
    const dir = mkdtempSync(join(tmpdir(), 'hue-mig-'));
    try {
      writeFileSync(join(dir, '001_a.sql'), 'create table a (id int);');
      writeFileSync(join(dir, '002_b.sql'), 'create table b (id int); select * from does_not_exist;');
      await expect(migrate(fresh, dir)).rejects.toThrow(/does_not_exist/);
      const t = await fresh.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`);
      expect(t.rows.map((r) => r.table_name)).not.toContain('a');
      expect(t.rows.map((r) => r.table_name)).not.toContain('schema_migrations');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await fresh.close();
    }
  });

  it('transactions commit on success and roll back on an error; rowCount follows node-postgres meaning', async () => {
    await db.exec('create table t (id int primary key, v text)');
    await db.transaction(async (tx) => {
      await tx.query('insert into t values (1, $1)', ['a']);
    });
    await expect(
      db.transaction(async (tx) => {
        await tx.query('insert into t values (2, $1)', ['b']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const rows = (await db.query<{ id: number }>('select id from t order by id')).rows;
    expect(rows).toEqual([{ id: 1 }]);
    expect((await db.query('select * from t')).rowCount).toBe(1);
    expect((await db.query('update t set v = $1', ['z'])).rowCount).toBe(1);
    expect((await db.query('delete from t where id = 99')).rowCount).toBe(0);
  });
});
