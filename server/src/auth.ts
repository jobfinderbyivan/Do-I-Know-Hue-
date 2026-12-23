/**
 * Bearer-secret authentication (docs/DECISIONS.md sections 7 and 9). The device keeps a random 32-byte secret; the
 * server stores only sha256(secret). There are no cookies and no passwords.
 *
 * The lookup key is the sha256 digest itself, so the database comparison reveals nothing about the secret (an attacker
 * cannot choose a secret whose digest has a chosen prefix). The digest is then compared again in constant time.
 */

import type { FastifyRequest } from 'fastify';
import { hashSecret, safeEqual, SECRET_PATTERN } from './crypto';
import type { Queryable } from './db/types';
import { HttpError } from './errors';

export interface AuthedUser {
  id: string;
  username: string;
  usernameKey: string;
  visible: boolean;
  consentAt: Date;
  policyVersion: string;
  createdAt: Date;
  lastSyncAt: Date | null;
}

/** The secret from `Authorization: Bearer <secret>`, or null when the header is missing or malformed. */
export function bearerSecret(req: Pick<FastifyRequest, 'headers'>): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = /^Bearer ([^\s]+)$/i.exec(header.trim());
  const secret = m?.[1];
  return secret !== undefined && SECRET_PATTERN.test(secret) ? secret : null;
}

interface UserRow {
  id: string;
  username: string;
  username_key: string;
  secret_hash: Uint8Array;
  visible: boolean;
  consent_at: Date;
  policy_version: string;
  created_at: Date;
  last_sync_at: Date | null;
}

export async function findUserBySecret(db: Queryable, secret: string): Promise<AuthedUser | null> {
  const digest = hashSecret(secret);
  const { rows } = await db.query<UserRow>(
    `select id, username, username_key, secret_hash, visible, consent_at, policy_version, created_at, last_sync_at
       from users where secret_hash = $1`,
    [digest],
  );
  const row = rows[0];
  if (!row || !safeEqual(Buffer.from(row.secret_hash), digest)) return null;
  return {
    id: row.id,
    username: row.username,
    usernameKey: row.username_key,
    visible: row.visible,
    consentAt: new Date(row.consent_at),
    policyVersion: row.policy_version,
    createdAt: new Date(row.created_at),
    lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at) : null,
  };
}

/** Like findUserBySecret, but answers 401 with the same message whether the header is missing, malformed or unknown. */
export async function requireUser(db: Queryable, req: Pick<FastifyRequest, 'headers'>): Promise<AuthedUser> {
  const secret = bearerSecret(req);
  const user = secret ? await findUserBySecret(db, secret) : null;
  if (!user) throw new HttpError(401, 'unauthorized', 'Missing or unknown secret. Send "Authorization: Bearer <secret>".');
  return user;
}
