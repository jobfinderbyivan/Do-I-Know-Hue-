/**
 * Server configuration from environment variables (docs/DECISIONS.md section 9, "Environment variables").
 *
 *   PORT              port to listen on (Railway injects it; default 8787 for local development)
 *   HOST              interface to bind (default 0.0.0.0, which Railway needs)
 *   DATABASE_URL      PostgreSQL connection string. REQUIRED in production. Unset in development = PGlite.
 *   BADGE_SIGNING_KEY HMAC key for certificates. REQUIRED in production; random per boot in development.
 *   NODE_ENV          'production' turns the two requirements above into hard errors.
 *   STATIC_DIR        built front end (default <cwd>/dist/web)
 *   PGLITE_DIR        PGlite data directory for development (default <cwd>/.pglite; the word 'memory' = in memory)
 *   DATABASE_SSL      auto | disable | require | verify (see db/pg.ts); DATABASE_CA_CERT = PEM text for 'verify'
 *   TRUST_PROXY       true (default) | false | a number of proxy hops. Client addresses are used for rate limiting only.
 *   PUBLIC_URL        public origin used to build certificate links, for example https://hue.example.com
 *   LOG_LEVEL         pino level (default info)
 */

import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export type DatabaseSslMode = 'auto' | 'disable' | 'require' | 'verify';

export interface ServerConfig {
  nodeEnv: string;
  production: boolean;
  port: number;
  host: string;
  databaseUrl: string | undefined;
  databaseSsl: DatabaseSslMode;
  databaseCaCert: string | undefined;
  /** undefined = in-memory PGlite. Ignored when `databaseUrl` is set. */
  pgliteDir: string | undefined;
  signingKey: string;
  /** True when the key was generated for this boot (development only): certificates from earlier boots will not verify. */
  signingKeyGenerated: boolean;
  staticDir: string;
  trustProxy: boolean | number;
  publicUrl: string | undefined;
  logLevel: string;
}

/** Shortest signing key accepted: 32 characters, which `openssl rand -hex 32` exceeds (64 characters). */
export const MIN_SIGNING_KEY_LENGTH = 32;
/** A repeated or patterned key ("aaaa...") is refused; a random 32-hex key has about 16 different characters. */
export const MIN_SIGNING_KEY_DISTINCT = 10;

function parseTrustProxy(raw: string | undefined): boolean | number {
  if (raw === undefined || raw === '' || raw === 'true') return true;
  if (raw === 'false') return false;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 10) return n;
  throw new ConfigError(`TRUST_PROXY must be true, false or a whole number of proxy hops (0 to 10), not "${raw}".`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): ServerConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  // Anything except an explicit development or test run is treated as production, and so is any Railway deployment, so a
  // misspelt NODE_ENV ("Production", "prod") cannot silently start on throwaway storage with a random signing key.
  const onRailway = Boolean(env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_ENVIRONMENT_NAME);
  const production = onRailway || (nodeEnv !== 'development' && nodeEnv !== 'test');
  const problems: string[] = [];

  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  if (production && !databaseUrl) {
    problems.push(
      'DATABASE_URL is not set. In production the server needs PostgreSQL. On Railway: add a Postgres database to the project and ' +
        'give this service a variable DATABASE_URL = ${{Postgres.DATABASE_URL}} (see docs/DEPLOY_RAILWAY.md).',
    );
  }

  let signingKey = env.BADGE_SIGNING_KEY?.trim() || undefined;
  let signingKeyGenerated = false;
  if (!signingKey) {
    if (production) {
      problems.push(
        'BADGE_SIGNING_KEY is not set. Generate a secret with `openssl rand -hex 32` and set it as a variable in the Railway dashboard. ' +
          'Never commit it and never paste it into a chat.',
      );
    } else {
      signingKey = randomBytes(32).toString('hex');
      signingKeyGenerated = true;
    }
  } else if (signingKey.length < MIN_SIGNING_KEY_LENGTH) {
    problems.push(`BADGE_SIGNING_KEY is too short (${signingKey.length} characters; at least ${MIN_SIGNING_KEY_LENGTH} are required). Use \`openssl rand -hex 32\`.`);
  } else if (new Set(signingKey).size < MIN_SIGNING_KEY_DISTINCT) {
    problems.push(`BADGE_SIGNING_KEY looks guessable (fewer than ${MIN_SIGNING_KEY_DISTINCT} different characters). Use \`openssl rand -hex 32\`.`);
  }

  const portRaw = env.PORT ?? '8787';
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push(`PORT must be a whole number from 0 to 65535, not "${portRaw}".`);

  const sslRaw = (env.DATABASE_SSL ?? 'auto').toLowerCase();
  if (!['auto', 'disable', 'require', 'verify'].includes(sslRaw)) problems.push(`DATABASE_SSL must be auto, disable, require or verify, not "${sslRaw}".`);

  let trustProxy: boolean | number = true;
  try {
    trustProxy = parseTrustProxy(env.TRUST_PROXY);
  } catch (e) {
    problems.push((e as Error).message);
  }

  const publicUrlRaw = env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (publicUrlRaw && !/^https?:\/\/[^\s/]+$/i.test(publicUrlRaw)) problems.push('PUBLIC_URL must be an origin such as https://hue.example.com (no path).');

  if (problems.length > 0) {
    throw new ConfigError(`Refusing to start${production ? ' in production' : ''}:\n - ${problems.join('\n - ')}`);
  }

  const pgliteRaw = env.PGLITE_DIR?.trim();
  return {
    nodeEnv,
    production,
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    databaseUrl,
    databaseSsl: sslRaw as DatabaseSslMode,
    databaseCaCert: env.DATABASE_CA_CERT?.trim() || undefined,
    pgliteDir: pgliteRaw === 'memory' ? undefined : resolve(cwd, pgliteRaw || '.pglite'),
    signingKey: signingKey as string,
    signingKeyGenerated,
    staticDir: resolve(cwd, env.STATIC_DIR?.trim() || 'dist/web'),
    trustProxy,
    publicUrl: publicUrlRaw || undefined,
    logLevel: env.LOG_LEVEL?.trim() || 'info',
  };
}
