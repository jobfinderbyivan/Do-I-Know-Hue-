/**
 * Certificates: POST /api/badge, GET /api/verify/:serial, GET /verify/:serial (docs/DECISIONS.md sections 6 and 9).
 *
 * A certificate is issued ONLY when the server's own recomputation over the stored card states shows Level 3
 * (every card best >= 5). The client's say-so counts for nothing. The signature (HMAC-SHA256) covers
 * `serial|userId|colors|span|deckId|issuedAt`; verification recomputes it from the database row, so a row that was
 * edited afterwards fails. Not covered by the signature (as section 9 specifies): style, deck name, display name.
 */

import type { FastifyInstance } from 'fastify';
import { TITLE_CERTIFIED, validateForServer, validateUsername } from '@shared';
import { requireUser } from '../auth';
import { type AppContext, serverToday } from '../context';
import { SERIAL_PATTERN, newSerial, signBadge, verifyBadgeSignature } from '../crypto';
import { HttpError } from '../errors';
import { parse } from '../http';
import { type CardTuple, type StoredStats, buildProgress } from '../progress-store';
import { badgeBody } from '../schemas';
import { VERIFY_PAGE_CSP, renderInvalidPage, renderValidPage } from '../verify-page';

/** Section 9 does not limit certificates per player; this keeps the table from growing without bound. */
const MAX_BADGES_PER_USER = 20;

interface BadgeRow {
  serial: string;
  user_id: string;
  style: string;
  colors_memorized: number;
  deck_size: number;
  memory_span_days: number;
  deck_id: string;
  deck_name: string;
  display_name: string;
  issued_at: Date;
  signature: string;
  visible: boolean;
}

type Lookup =
  | { status: 'unknown' }
  | { status: 'tampered' }
  | { status: 'valid'; row: BadgeRow };

export function registerBadgeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, deck } = ctx;

  const origin = (req: { protocol: string; hostname: string }): string => ctx.publicUrl ?? `${req.protocol}://${req.hostname}`;

  app.post('/api/badge', { ...ctx.limit('badge', true) }, async (req, reply) => {
    const user = await requireUser(db, req);
    const body = parse(badgeBody, req.body, 'body');
    let displayName = user.username;
    if (body.displayName !== undefined) {
      // The name is printed on a public page: it must satisfy the same rules as a username (shared/username.ts).
      const check = validateUsername(body.displayName);
      if (!check.ok) throw new HttpError(400, 'bad-display-name', check.message ?? 'That display name is not allowed.', { reason: check.code });
      displayName = check.display;
      // Not somebody else's name: a certificate must not carry another player's identity.
      const other = await db.query('select 1 from users where username_key = $1 and id <> $2', [check.key, user.id]);
      if (other.rows.length > 0) throw new HttpError(400, 'display-name-taken', 'That name belongs to another player.');
    }
    const today = serverToday(ctx);
    const issuedAt = ctx.now();

    const issued = await db.transaction(async (tx) => {
      const locked = await tx.query('select id from users where id = $1 for update', [user.id]);
      if (locked.rows.length === 0) throw new HttpError(401, 'unauthorized', 'Missing or unknown secret.');
      const { rows } = await tx.query<{ deck_id: string; started_on: string; cards: Record<string, CardTuple>; stats: StoredStats }>(
        'select deck_id, started_on::text as started_on, cards, stats from progress where user_id = $1',
        [user.id],
      );
      const stored = rows[0];
      const notYet = new HttpError(403, 'level-3-required', 'A certificate needs every color recalled correctly five times in a row (Level 3), as the server counts it.');
      if (!stored || stored.deck_id !== deck.deckId) throw notYet;
      // Recompute from the stored card states now; do not rely on the numbers saved at sync time.
      const result = validateForServer(buildProgress(stored.deck_id, stored.started_on, stored.cards, stored.stats), { size: deck.size, ids: deck.ids }, today, null);
      const counts = result.sanitisedCounts;
      if (!result.ok || !counts.level3) throw notYet;

      const have = await tx.query<{ n: number }>('select count(*)::int as n from badges where user_id = $1', [user.id]);
      if ((have.rows[0]?.n ?? 0) >= MAX_BADGES_PER_USER) {
        throw new HttpError(409, 'badge-limit', `At most ${MAX_BADGES_PER_USER} certificates per player.`);
      }

      for (let attempt = 0; attempt < 5; attempt++) {
        const serial = newSerial();
        const fields = { serial, userId: user.id, colors: counts.best5, memorySpanDays: counts.memorySpanDays, deckId: deck.deckId, issuedAt };
        const signature = signBadge(fields, ctx.signingKey);
        // ON CONFLICT instead of catching the error: on PostgreSQL a failed statement aborts the whole transaction, so a
        // retry loop around a caught unique violation could never succeed.
        const inserted = await tx.query<{ serial: string }>(
          `insert into badges (serial, user_id, style, colors_memorized, deck_size, memory_span_days, deck_id, deck_name, display_name, issued_at, signature)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11)
           on conflict (serial) do nothing returning serial`,
          [serial, user.id, body.style, counts.best5, counts.deckSize, counts.memorySpanDays, deck.deckId, deck.name, displayName, issuedAt.toISOString(), signature],
        );
        if (inserted.rows.length > 0) return { serial, colors: counts.best5, deckSize: counts.deckSize, span: counts.memorySpanDays };
      }
      throw new HttpError(500, 'internal', 'Could not allocate a serial number. Try again.');
    });

    reply.code(201);
    const verifyPath = `/verify/${issued.serial}`;
    return {
      serial: issued.serial,
      style: body.style,
      title: TITLE_CERTIFIED,
      displayName,
      colorsMemorized: issued.colors,
      deckSize: issued.deckSize,
      deckName: deck.name,
      memorySpanDays: issued.span,
      issuedAt: issuedAt.toISOString(),
      verifyPath,
      verifyUrl: `${origin(req)}${verifyPath}`,
    };
  });

  async function lookup(serialRaw: string): Promise<Lookup> {
    const serial = serialRaw.trim().toUpperCase();
    if (!SERIAL_PATTERN.test(serial)) return { status: 'unknown' };
    const { rows } = await db.query<BadgeRow>(
      `select b.serial, b.user_id::text as user_id, b.style, b.colors_memorized, b.deck_size, b.memory_span_days, b.deck_id,
              b.deck_name, b.display_name, b.issued_at, b.signature, u.visible
         from badges b join users u on u.id = b.user_id where b.serial = $1`,
      [serial],
    );
    const row = rows[0];
    if (!row) return { status: 'unknown' };
    const fields = {
      serial: row.serial,
      userId: row.user_id,
      colors: row.colors_memorized,
      memorySpanDays: row.memory_span_days,
      deckId: row.deck_id,
      issuedAt: new Date(row.issued_at),
    };
    return verifyBadgeSignature(fields, row.signature, ctx.signingKey) ? { status: 'valid', row } : { status: 'tampered' };
  }

  // JSON for the app. Never includes the user id or the secret hash.
  app.get('/api/verify/:serial', { ...ctx.limit('verify') }, async (req, reply) => {
    const { serial } = req.params as { serial: string };
    const found = await lookup(serial);
    if (found.status === 'unknown') {
      reply.code(404);
      return { valid: false, reason: 'unknown-serial' };
    }
    if (found.status === 'tampered') {
      reply.code(409);
      return { valid: false, reason: 'signature-mismatch' };
    }
    const r = found.row;
    return {
      valid: true,
      serial: r.serial,
      title: TITLE_CERTIFIED,
      displayName: r.visible ? r.display_name : null,
      colorsMemorized: r.colors_memorized,
      deckSize: r.deck_size,
      deckName: r.deck_name,
      memorySpanDays: r.memory_span_days,
      style: r.style,
      issuedAt: new Date(r.issued_at).toISOString(),
    };
  });

  // The page a QR code on a badge opens.
  app.get('/verify/:serial', { ...ctx.limit('verify') }, async (req, reply) => {
    const { serial } = req.params as { serial: string };
    const found = await lookup(serial);
    reply.header('content-type', 'text/html; charset=utf-8').header('content-security-policy', VERIFY_PAGE_CSP).header('cache-control', 'no-store');
    if (found.status === 'unknown') return reply.code(404).send(renderInvalidPage('unknown'));
    if (found.status === 'tampered') return reply.code(409).send(renderInvalidPage('tampered'));
    const r = found.row;
    return reply.send(
      renderValidPage({
        serial: r.serial,
        displayName: r.visible ? r.display_name : null,
        colorsMemorized: r.colors_memorized,
        deckSize: r.deck_size,
        deckName: r.deck_name,
        memorySpanDays: r.memory_span_days,
        issuedAt: new Date(r.issued_at),
      }),
    );
  });
}
