/**
 * Process entry (bundled by `npm run build:server` into dist/server/index.js; `npm run dev:server` runs it with tsx).
 * Reads configuration, opens the database, applies migrations, builds the app, listens, and shuts down on SIGTERM.
 */

import { buildApp } from './app';
import { ConfigError, loadConfig } from './config';
import { createDb, migrate, resolveMigrationsDir } from './db';
import { loadDeckFile } from './deck';

async function withRetry<T>(what: string, attempts: number, fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      console.warn(JSON.stringify({ level: 'warn', msg: `${what} not ready (attempt ${i} of ${attempts}): ${(err as Error).message}. Retrying in 5 s.` }));
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const log = (level: 'info' | 'warn' | 'error', msg: string): void => {
    console[level === 'info' ? 'log' : level](JSON.stringify({ level, time: new Date().toISOString(), msg }));
  };
  if (config.signingKeyGenerated) {
    log('warn', 'BADGE_SIGNING_KEY is not set: using a random key for this run. Certificates issued by earlier runs will not verify. (Development only.)');
  }

  // The database service may still be starting when this one does: retry for about 40 seconds before giving up.
  const { db, migrations } = await withRetry('database', 8, async () => {
    const opened = await createDb(config, (err) => log('error', `database pool error: ${err.message}`));
    try {
      return { db: opened, migrations: await migrate(opened, resolveMigrationsDir(import.meta.url, process.env.MIGRATIONS_DIR)) };
    } catch (err) {
      await opened.close().catch(() => undefined);
      throw err;
    }
  });
  log('info', `database: ${db.kind}; migrations applied: ${migrations.applied.length}, already applied: ${migrations.alreadyApplied}`);

  const { deck, path: deckPath } = loadDeckFile(config.staticDir);
  const app = await buildApp({
    db,
    deck,
    staticDir: config.staticDir,
    signingKey: config.signingKey,
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
    publicUrl: config.publicUrl,
  });
  app.log.info({ deckId: deck.manifest.deckId, cards: deck.cards.length, deckPath }, 'deck loaded');

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    // Railway sends SIGTERM and, unless RAILWAY_DEPLOYMENT_DRAINING_SECONDS is set, kills the process at once.
    setTimeout(() => process.exit(1), 10_000).unref();
    try {
      await app.close(); // stop accepting, finish in-flight requests
      await db.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ errorMessage: (err as Error).message }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err: unknown) => {
  console.error('Server failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
