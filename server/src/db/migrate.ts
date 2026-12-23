/**
 * Migrations (docs/DECISIONS.md section 9): plain SQL files `server/migrations/NNN_name.sql`, applied at startup in ONE
 * transaction that first takes a Postgres advisory lock, so two overlapping Railway deployments cannot both migrate
 * (the second waits, then finds everything applied). Applied files are recorded in `schema_migrations` with a
 * checksum; an applied file that was edited afterwards stops the start-up instead of silently drifting.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './types';

/** Arbitrary constant for pg_advisory_xact_lock: "DIKH" in ASCII. */
const MIGRATION_LOCK_KEY = 0x44494b48;

const FILE_SHAPE = /^(\d{3})_([a-z0-9_]+)\.sql$/;

/**
 * Finds server/migrations from the entry file. In development the entry is server/src/index.ts (../migrations); in the
 * bundle it is dist/server/index.js (../../server/migrations, which the Dockerfile copies). MIGRATIONS_DIR overrides.
 */
export function resolveMigrationsDir(entryUrl: string, override?: string): string {
  if (override) return resolve(override);
  const here = dirname(fileURLToPath(entryUrl));
  const candidates = [resolve(here, '../migrations'), resolve(here, '../../server/migrations'), resolve(process.cwd(), 'server/migrations')];
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error(`Cannot find server/migrations (looked in ${candidates.join(', ')}). Set MIGRATIONS_DIR.`);
  return found;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: number;
}

export async function migrate(db: Db, dir: string): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => FILE_SHAPE.test(f)).sort();
  const loaded = await Promise.all(
    files.map(async (file) => {
      const sql = await readFile(join(dir, file), 'utf8');
      return { file, version: file.slice(0, 3), sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );

  return db.transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await tx.exec(`create table if not exists schema_migrations (
      version text primary key,
      name text not null,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);
    const done = new Map((await tx.query<{ version: string; checksum: string }>('select version, checksum from schema_migrations')).rows.map((r) => [r.version, r.checksum]));
    const applied: string[] = [];
    for (const m of loaded) {
      const known = done.get(m.version);
      if (known !== undefined) {
        if (known !== m.checksum) throw new Error(`Migration ${m.file} was changed after it was applied. Add a new migration instead of editing an old one.`);
        continue;
      }
      await tx.exec(m.sql);
      await tx.query('insert into schema_migrations (version, name, checksum) values ($1, $2, $3)', [m.version, m.file, m.checksum]);
      applied.push(m.file);
    }
    return { applied, alreadyApplied: loaded.length - applied.length };
  });
}
