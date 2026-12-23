-- Do I Know Hue leaderboard schema (docs/DECISIONS.md section 9, "Data model"). Plain SQL that runs unchanged on
-- PostgreSQL (Railway) and PGlite (local development and tests). gen_random_uuid() is built in since PostgreSQL 13.
--
-- PRIVACY (section 7): there is deliberately NO column for an IP address, a user agent or an email. The rate limiter
-- keeps client addresses in memory only. Only `secret_hash` (sha256 of the device secret) authenticates a player.
--
-- Every table that holds a player's data references users(id) ON DELETE CASCADE, so DELETE /api/me removes the
-- user and every row about them with one statement (section 7: "Deletion must actually delete").

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Display form (the player's capitalisation) and the lower-case key that uniqueness is decided on (shared/username.ts).
  username      text NOT NULL CHECK (char_length(username) BETWEEN 3 AND 20),
  username_key  text NOT NULL UNIQUE,
  -- sha256 of the base64url device secret. Unique: two players can never share a secret.
  secret_hash   bytea NOT NULL UNIQUE CHECK (octet_length(secret_hash) = 32),
  consent_at    timestamptz NOT NULL,
  policy_version text NOT NULL,
  visible       boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_sync_at  timestamptz
);

-- The last accepted snapshot. `cards` maps card id to [streak, best, first, last, due, longestGap, wrong] (the wire
-- format of PUT /api/sync, kept as is to save space). `rev` counts accepted syncs.
CREATE TABLE progress (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  deck_id    text NOT NULL,
  rev        integer NOT NULL DEFAULT 0 CHECK (rev >= 0),
  started_on date NOT NULL,
  cards      jsonb NOT NULL,
  stats      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Counts RECOMPUTED by the server (shared/validate.ts), never copied from the client.
-- `updated_at` here is the time the (out1, out2, out3) triple last CHANGED, not the last sync: it is the tie-break
-- ("whoever reached the score first ranks higher"), so syncing more often must not push a player down.
-- Added beyond the section 9 column list: `last_played_on` (so the board can show a day streak that has lapsed).
CREATE TABLE stats (
  user_id             uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  deck_id             text NOT NULL,
  deck_size           integer NOT NULL CHECK (deck_size >= 0),
  out1                integer NOT NULL CHECK (out1 >= 0),
  out2                integer NOT NULL CHECK (out2 >= 0),
  out3                integer NOT NULL CHECK (out3 >= 0),
  level               smallint NOT NULL CHECK (level BETWEEN 0 AND 3),
  level1_on           date,
  level2_on           date,
  level3_on           date,
  memory_span_days    integer NOT NULL DEFAULT 0 CHECK (memory_span_days >= 0),
  month_proven        boolean NOT NULL DEFAULT false,
  answers             integer NOT NULL DEFAULT 0 CHECK (answers >= 0),
  correct             integer NOT NULL DEFAULT 0 CHECK (correct >= 0),
  day_streak          integer NOT NULL DEFAULT 0 CHECK (day_streak >= 0),
  longest_day_streak  integer NOT NULL DEFAULT 0 CHECK (longest_day_streak >= 0),
  last_played_on      date,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Leaderboard indexes (section 9). One per board ordering, so every board is an index scan per deck.
-- Section 9 asks for an index "filtered to visible users"; visibility lives on users, and a partial index cannot
-- look at another table, so the filter is applied by the query instead (hidden users are rare).
CREATE INDEX stats_board_overall_idx ON stats (deck_id, out3 DESC, out2 DESC, out1 DESC, user_id);
CREATE INDEX stats_board_weekly_idx  ON stats (deck_id, out2 DESC, out3 DESC, out1 DESC, user_id);
CREATE INDEX stats_board_daily_idx   ON stats (deck_id, out1 DESC, out3 DESC, out2 DESC, user_id);

-- A certificate. The signature (HMAC-SHA256, server/src/crypto.ts) covers serial|user_id|colors|span|deck_id|issued_at.
-- Added beyond the section 9 column list: `deck_id` (the signature needs it and the deck can change later) and
-- `display_name` (what the certificate says).
CREATE TABLE badges (
  serial            text PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  style             text NOT NULL,
  colors_memorized  integer NOT NULL CHECK (colors_memorized >= 0),
  deck_size         integer NOT NULL CHECK (deck_size >= 0),
  memory_span_days  integer NOT NULL CHECK (memory_span_days >= 0),
  deck_id           text NOT NULL,
  deck_name         text NOT NULL,
  display_name      text NOT NULL,
  issued_at         timestamptz NOT NULL,
  signature         text NOT NULL
);
CREATE INDEX badges_user_idx ON badges (user_id);
