# Do I Know Hue: build decisions (authoritative)

Every build agent and every future contributor follows this document. Where it says CALCULATED the number came from running code (see `docs/research/`); INFERENCE means a design judgment, not evidence.

## 1. What this is

A one-tap color-name flashcard game. You see a color, you tap its name, the color moves on by itself. A spaced-repetition schedule brings each color back at growing intervals. Finish the whole deck and you can export a "Certified Color Knower" badge. A leaderboard (hosted on Railway) ranks players by how many colors they have out of their queues.

It is an **idea-only remake** of the iOS app HueKnew (https://github.com/atomantic/HueKnew). HueKnew's licence allows personal, non-commercial use only and requires derivatives to carry the same restrictions. Therefore:

- **Idea-only rule.** Do not copy any HueKnew code, UI text, color descriptions, images, screenshots, icons, or its `colors.tsv` dataset. Reimplement only the general idea (learn color names by quiz) from this written specification. Do not name the product HueKnew.
- Nothing in `/home/user/atomantic/hueknew` may be copied or imported into this repository.
- **Disclosure.** This is idea-only, not a formal clean-room: the research phase read HueKnew's `colors.tsv` once to measure overlap with `color-name-list` (`docs/research/data-and-ordering.md` section 8) and looked at its interaction flow for the tap comparison, and the reader and the builder were the same session. Nothing from HueKnew was copied (a reviewer compared the repository against a local checkout: no shared color descriptions, asset names or code).
- This is the builder's reading, not legal advice. The user may wish to ask the HueKnew author for permission.

Platform: an installable web app (Progressive Web App, PWA) plus a Node server, because the leaderboard needs a hosted backend. HueKnew itself is iOS-only SwiftUI, so this is a rebuild, not a port.

## 2. North-star metric: fewest user interactions

| Moment | Target taps | Notes |
|---|---|---|
| App open to first card | **0** | No menu, no onboarding, no account, no permission prompt. The first card is on screen immediately. |
| Answer one card | **1** | Tap the name. No "Next", no "Flip", no "Confirm". Keyboard 1 to 4 also answers. |
| Card to card | **0** | Auto-advance after the feedback animation. |
| Finish a session | 0 | The session ends by itself with a "done for today" screen. |
| See stats | 1 | One small icon. |
| Open leaderboard (already joined) | 2 | Stats icon, then the Leaderboard row. |
| Join leaderboard (one time) | 2 taps to open, then type a username, 1 consent toggle, 1 button | One screen: username field with live availability, one consent toggle, one button. Opening the leaderboard is the only thing that triggers it. |
| Choose and export a badge | 3 | Stats icon, the Badge row, then Export; swiping the live-preview carousel to choose is not a tap. The stats icon stays pressable on the Done screen. |

An automated end-to-end test asserts the card-loop part of this budget by counting input events (0 before the first card, exactly 1 per card). The leaderboard and badge rows are counted by hand here and are not asserted by a test.

## 3. The question

- Default direction: show a color (the whole screen is that color), choose its name from buttons in the thumb zone.
- Options: **3 for the first 15 introduced cards, 4 afterwards** (JUDGMENT). Chance accuracy 33.3% then 25% (CALCULATED).
- Distractors: see `docs/research/data-and-ordering.md` sections 4 and 5. Floor 0.04 Oklab between any two options, bands by tier (T0 at least 0.15, T1 at least 0.12 and a different family, T2 0.08 to 0.25, T3 0.06 to 0.16, T4 0.045 to 0.11, T5 0.04 to 0.07), plus the rejection rules (no near-identical spelling pairs, no shared-word lookalikes, never two options visually identical). In 1,690 sampled questions every question could be filled without widening a band (CALCULATED).
- A wrong answer is **not** re-shown the same day: it is due tomorrow (see section 5). This keeps one attempt per card per day, which minimizes taps.

## 4. The deck

- File: `web/public/deck.json`, produced at build time by `scripts/build-deck.ts`. Format:

```json
{
  "manifest": {
    "schema": 1,
    "deckId": "<12 hex chars, sha1 of the card ids joined by comma>",
    "size": 4447,
    "kind": "provisional | register",
    "source": { "name": "", "url": "", "license": "", "commit": "", "retrievedAt": "" },
    "families": ["red","orange","yellow","green","teal","blue","purple","magenta","pink","brown","white","grey","black"],
    "attribution": "text shown on the Credits screen"
  },
  "cards": [ ["<id>", "<name>", "<rrggbb>", <tier 0-5>, <familyIndex>] ]
}
```

- `cards` is already in **introduction order**. `id` is the lowercase hex, with `-2`, `-3` suffixes on collision. It is stable across rebuilds when name and hex are unchanged.
- **The card count is data-driven. Never hard-code "6,000+" or any number.** Leaderboard and stats read `manifest.size`.
- **Provisional deck (shipped now):** "Deck A" = 4,447 cards from the MIT-licensed `color-name-list` (pinned commit in `data/source/color-name-list/PROVENANCE.json`): Best of (5,000) minus 2 hygiene drops, then greedy perceptual thinning at 0.005 Oklab. No natural subset lands at 6,000 to 7,000 (CALCULATED); the app must not contrive one.
- **Registry decision (2026-12-23).** The user pointed to a register of 6,000+ names at `https://color-register.org/color/`. The site exists and answers. It calls itself "The Official Register of Color Names" but its own Terms of Service (RTOC version 2.6, effective 2026-11-16) say: "We're a private registry, not a government or educational body", and its entries are names that individuals and businesses buy. The Terms, section 4, say the site licence "does not include downloading or copying data from the Register for the benefit of another vendor or third party" nor "any use of data mining, robots, or similar data-gathering and extraction tools"; section 11 prohibits copying or using the content "for commercial or public purposes" without written permission. `robots.txt` allows crawling (and asks for a 5-second delay), but the Terms govern, and the user's own extraction spec says to respect the site's terms. **So the register's names are NOT scraped and NOT shipped.** The app ships the provisional MIT deck. `scripts/extract-register.ts` refuses to contact the real host unless `--written-permission <file>` points to the owner's written reply (`docs/REGISTER_PERMISSION_REQUEST.md` is a draft request). If permission arrives: probe, crawl at the 5-second delay (about 9.5 hours for every entry page, resumable), validate, `npm run build:deck:register`, and show the register's required attribution.
- **Wording:** the product never calls itself "official". The register itself is a private, commercial naming service, and the provisional deck is a community-curated list. The badge says "Certified Color Knower" for the deck it names, not "all official colors in the world".
- **Bigger deck without the register (optional, not done):** the MIT `color-name-list` has 32,004 names. Thinning the whole list instead of only "Best of" could reach 6,000+ cards, but NO shipped command does it: turning the thinning off on the "Best of" pool gives 4,998 cards at most (MEASURED by a reviewer), so a whole-list option still has to be written, and the 32,004 names have had no human review for offensive or odd names. This is a product choice, not a data fact, so it is left to the user.
- Provisional-deck attribution (MIT): see `THIRD_PARTY_NOTICES.md`; also shown on the in-app Credits screen.

### Ordering ("very, very easy first")

(CALCULATED pipeline, JUDGMENT parameters, details in `docs/research/data-and-ordering.md` section 2.)

- T0 = the 11 basics, **hard-coded first in this order**: Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey. (They are not the lowest-scoring cards under any reasonable score, so this must be an explicit rule.)
- T1 = "transparent" names (Olive, Mint, Light Pink, Dark Orange...).
- T2 to T5 = quartiles of the difficulty score `S = 0.20 length + 0.25 rarity + 0.20 anchor + 0.10 foreign + 0.25 distinct`.
- Within a tier: easiest first, but never repeat a color family seen in the previous 3 cards (look-ahead window 60). Families: the 13-family classifier in section 3.1 of that report.

## 5. The scheduler (interpretation of the user's wording)

The user's wording is ambiguous ("2 days, then 2 days later, then 8 days, always increasing"). Reading used: **doubling**.

- `streak` = consecutive correct answers. Interval after a correct answer: `min(365, 2^streak)` days: 2, 4, 8, 16, 32, 64, 128, 256, 365.
- **Wrong answer:** `streak = 0`, due the next day, and it keeps coming back every day until answered correctly, then the ladder restarts at 2 days. This is the literal reading of the user's text. The simulation found "streak minus 2" would cut total taps by about 40% (CALCULATED, with an assumed recall model); it is one constant (`LAPSE_DROP`) and is left at "reset" so the user decides.
- **Dates:** a card's due date is a local calendar date string `YYYY-MM-DD` (not 24-hour multiples). Due when `due <= today`. **The day rolls over at 04:00 local time.** (A 24-hour rule is one day late across daylight-saving changes; CALCULATED.)
- **Same-day repeat or clock moved backwards:** ignored (card unchanged).
- **Server plausibility rules (`shared/validate.ts`):** answer number `s` cannot happen sooner than `minDaysForStreak(s)` days after the first answer (`2^s - 2` up to streak 9, then 365 more per step; closed form, streak and best are capped at 99); `longestGap` can be at most the span from first to last answer and at least `intervalDays(best - 1)` (the app only shows a card once it is due). These are plausibility checks, not tamper-proofing: they stop accidents and crude edits, NOT a consistent forged history.
- **New-card pacing:** `newToday = clamp(B - dueToday, F, r)` with budget `B = 150`, maximum `r = 30`, floor `F = 5` (CALCULATED: with realistic recall this gives about 6.8 minutes a day on average, 9.1 minutes at the 95th percentile; budgets at or below 100 stall a 6,838-card deck).
- **Catch-up:** if the user was away, cap one day's reviews at 250 (1.5 times the normal load), shortest interval first, then oldest due. A late correct answer advances the ladder fully.
- **Honest time-to-finish:** with 6,838 cards the median day of Level 3 is about day 766 at the defaults (CALCULATED, assumed recall model), so the game is a long journey. The app therefore shows small, early milestones (the 11 basics, first 100, first 500...) and never promises a short finish. The provisional 4,447-card deck is shorter.

### Queues and levels

Queues are by streak (cadence):

| Queue | Cards with | They return |
|---|---|---|
| Daily | streak 0 (never answered correctly, or just missed) | every day |
| Weekly | streak 1 to 2 | every 2 or 4 days |
| Monthly | streak 3 to 4 | every 8 or 16 days |
| Resting | streak 5 or more | every 32 days or more |

**Levels are latched on each card's best-ever streak (`best`), never on current state**, because the live reading (every card at the threshold at the same moment) is practically unreachable unless recall is near perfect: an earlier simulation reached it in 0 of 200 runs (that script was not kept, so the figure is not reproducible), and a later reviewer's constant-recall simulation reached the latch on about day 242 at perfect recall, day 364 at 90% and day 602 at 80% on the shipped deck (MEASURED, script not kept either):

- **Level 1, Daily Clear:** every card has `best >= 1`.
- **Level 2, Weekly Clear:** every card has `best >= 3`.
- **Level 3, Certified Color Knower (beat the game):** every card has `best >= 5`.
- Bonus label **Month-Proven:** the minimum over cards of the longest proven recall gap is at least 30 days.

**Honesty rule.** Do not claim "no cards for a month". At Level 3 a large share of the deck is still due within 30 days (18% to 48% in the first simulation, 24% to 37% in the reviewer's; neither script is kept). The truthful claim is: "every color recalled correctly five times in a row", with **memory span = the minimum over cards of the longest proven recall gap in days** (16 days typical at Level 3, 30 or more when Month-Proven). The badge shows that number.

Leaderboard counts use **current** state ("cards not in the queue right now"): `out1 = #streak >= 1`, `out2 = #streak >= 3`, `out3 = #streak >= 5`. Default ranking is deepest first (`out3`, then `out2`, then `out1`); a pure random clicker with 4 choices still unlocks about 1,086 of 6,838 cards in a year at the first rung (CALCULATED), so shallow counts alone must not decide the headline rank.

### Card state

```ts
interface CardState { streak: number; best: number; first: ISODate | null; last: ISODate | null; due: ISODate | null; longestGap: number; wrong: number }
```

`first` is the first-answer date (needed by the server's plausibility check: answer number `s` cannot happen earlier than `2^s - 2` days after `first`). The test vectors in `shared/__fixtures__/scheduler-vectors.json` use the first six fields; compare with `toMatchObject`.

## 6. Badge

- Name: **Certified Color Knower** (alternates by style: **Knower of Official Colors** only if the deck source qualifies per section 4).
- Data on every badge: number of colors memorized, deck name, memory span in days (the honest definition above), date earned, display name, certificate serial and verification link/QR **only if the user joined the leaderboard**. A local-only badge is labelled "self-reported", never "certified".
- Six personality styles chosen from a swipeable live-preview carousel. Export PNG 1080 by 1080 and 1200 by 630, through the Web Share API with a download fallback.

## 7. Privacy and consent

- Local-first: all play works offline with no account. Progress lives in IndexedDB.
- The leaderboard needs a **unique username** and an **explicit consent** recorded with a timestamp and policy version. No email, no password. A random secret generated on the device authenticates later syncs; the server stores only its hash.
- The user can withdraw consent and delete all server data from the app. Deletion must actually delete.

## 8. Stack

TypeScript everywhere, ESM. Web: Vite, React, `motion` (animation), self-hosted variable fonts (Fraunces and Inter via `@fontsource-variable`). Server: Fastify, Postgres on Railway (`pg`), `@electric-sql/pglite` for local runs and tests, `zod` for validation. Tests: Vitest, Playwright. One Railway service serves the built front end and the API; a second Railway resource is the Postgres database.

Repository layout: `shared/` (pure logic, no DOM or Node APIs), `web/`, `server/`, `scripts/`, `data/`, `docs/`, `tests/`.

## 9. Server, API contract and Railway

Evidence labels: CITED = seen in the search results of this session (documentation pages on docs.railway.com were not individually opened); UNVERIFIED = remembered or inferred, the server builder must re-check it with a search before relying on it.

**One Railway service** serves the built front end (`dist/web`) and the JSON API; **one Railway Postgres** database stores users. The same code runs locally against PGlite (WebAssembly Postgres) when `DATABASE_URL` is not set.

- CITED: Railway reads `railway.json` or `railway.toml` from the repository and values in code override dashboard settings. Healthcheck: `deploy.healthcheckPath` and `deploy.healthcheckTimeout` (seconds); Railway waits for a 200 before switching traffic; if the app filters by hostname it must allow `healthcheck.railway.app`. The app must read `process.env.PORT` and bind `0.0.0.0`. Adding a Postgres service gives the app a `DATABASE_URL` variable (UNVERIFIED detail: it may need a reference variable such as `${{Postgres.DATABASE_URL}}` on the app service).
- Ship a `Dockerfile` (multi-stage, Node 22, `npm ci`, `npm run build`, `npm start`; no hard-coded port) and a `railway.json` using the Dockerfile builder, `healthcheckPath: "/health"`, restart on failure. Do not rely on a default builder choice (UNVERIFIED which is current).
- Migrations: plain SQL files in `server/migrations/NNN_name.sql`, applied at startup inside a transaction guarded by a `schema_migrations` table and a Postgres advisory lock (safe with overlapping deployments). Seeing "no `DATABASE_URL` in production" must stop the process with a clear message.
- Environment variables: `PORT`, `DATABASE_URL` (required in production), `BADGE_SIGNING_KEY` (required in production; HMAC key; the user sets it in the Railway dashboard, never in chat or in git; generate a random one per boot in development), `NODE_ENV`, optional `STATIC_DIR`.

### Data model (Postgres)

`users(id uuid pk, username text, username_key text unique, secret_hash bytea, consent_at timestamptz, policy_version text, visible boolean, created_at, last_sync_at)`; `progress(user_id pk references users on delete cascade, deck_id text, rev int, started_on date, cards jsonb, stats jsonb, updated_at)`; `stats(user_id pk references users on delete cascade, deck_id text, deck_size int, out1 int, out2 int, out3 int, level int, level1_on date, level2_on date, level3_on date, memory_span_days int, month_proven boolean, answers int, correct int, day_streak int, longest_day_streak int, updated_at)`; `badges(serial text pk, user_id references users on delete cascade, style text, colors_memorized int, deck_size int, memory_span_days int, deck_name text, issued_at timestamptz, signature text)`. Leaderboard index on `(deck_id, out3 desc, out2 desc, out1 desc, user_id)` filtered to visible users.

### Endpoints (all JSON unless noted; same origin, no cookies)

| Method and path | Purpose |
|---|---|
| `GET /health` | `{ok:true}`; checks the database. Used by the Railway healthcheck. |
| `GET /api/username/available?name=` | `{available, normalized, reason?}` using `shared/username.ts`. |
| `POST /api/join` | Body `{username, secret, consent:true, policyVersion, deckId}`. `secret` = 32 random bytes, base64url, generated on the device. Consent must be literally `true`. Stores `sha256(secret)`. Answers 200 (not 201) when the same name AND the same secret are repeated (idempotent). 409 codes: `username-taken`, `deck-mismatch`, `secret-in-use`. 400 codes: `invalid-username`, `consent-required`, `bad-secret`. |
| `PUT /api/sync` | Header `Authorization: Bearer <secret>`. Body `{deckId, rev, today, startedOn, full:boolean, cards:{id:[streak,best,first,last,due,longestGap,wrong]}, stats:{answers,correct,dayStreak,longestDayStreak}}`. The server validates with `shared/validate.ts`, **recomputes** counts from card states (never trusts client totals), stores, and returns `{rev, counts, levels, issues, rank}`. Deltas merge into stored state; `full:true` replaces it. The server ignores the client `rev` and counts accepted syncs itself. 409 codes: `deck-mismatch`, `full-required`. 422 codes: `implausible` (with `issues`) and `clock-skew` (with `serverToday`). |
| `GET /api/leaderboard?board=overall\|daily\|weekly\|monthly&limit=&offset=` | Entries `{rank, username, out1, out2, out3, level, memorySpanDays, dayStreak, accuracy}` for the current deck only, `deckSize`, `total`; with a valid bearer header also `me`: a full row, or `{username, rank:null, visible, onBoard:false}`, or absent for an unknown secret. Default sort deepest first (`out3`, `out2`, `out1`, then earlier `updated_at`, then username). |
| `GET /api/me` / `PATCH /api/me {visible}` / `DELETE /api/me` | Profile; withdraw or restore consent (hides or shows the user on boards); **hard delete** of the user and every row about them (cascade), returns 204. |
| `POST /api/badge` | Bearer. Body `{style, displayName?}`. Only if the server-recomputed state has Level 3: issues serial `HUE-XXXX-XXXX` and an HMAC-SHA256 signature over `serial|userId|colors|span|deckId|issuedAt`. Answers 201 with `serial, style, title, displayName, colorsMemorized, deckSize, deckName, memorySpanDays, issuedAt, verifyPath, verifyUrl`. The display name must follow the username rules (400 `bad-display-name`, 400 `display-name-taken`). Otherwise 403. |
| `GET /verify/:serial` (HTML) and `GET /api/verify/:serial` | Public certificate check: recomputes the signature, shows the honest fields. Never shows the secret hash or user id. |

- **Error body shape:** every error is `{ code, message, ...extra }`; 429 also carries `retryAfterSeconds` and the `Retry-After` header. The verify page shows the certificate issue date. `server/src/contract.test.ts` pins all of this against the client parsers.
- **Railway facts** (read from Railway's docs on 2026-12-23; re-check before relying on them): Config as Code (`railway.json`) is deprecated and new services cannot opt in, so `docs/DEPLOY_RAILWAY.md` does not depend on it. `DATABASE_URL` is not injected automatically; set it to the reference variable `${{Postgres.DATABASE_URL}}`. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`. TLS to Railway Postgres is probably self-signed, so `DATABASE_SSL` defaults to `auto`. Keep one replica (rate limits live in memory). The Docker image has NOT been built (no Docker daemon here); its steps were emulated in a clean copy.
- **`TRUST_PROXY` is UNVERIFIED.** Railway's page names `X-Real-IP` for the client address and does not state a hop count or how a client-written `X-Forwarded-For` is handled. MEASURED in the browser suite: with the default `true`, a visitor can mint a fresh join bucket per fake `X-Forwarded-For` value. The default stays `true` because a wrong hop count would put everyone in one bucket. After the first deploy, test as `docs/DEPLOY_RAILWAY.md` section 10 says and set a hop count if the join limit can be dodged.
- The server reads `dist/web/deck.json` at startup for the active `deckId`, `size` and the set of valid card ids. A different `deckId` in a request is rejected with a clear code; boards show only the active deck.
- Integrity: plausibility checking only (see `shared/validate.ts` header). Honest limit (MEASURED by a reviewer): a new account can send ONE sync claiming a complete, consistent 250-day history and receive Level 3, rank 1 and a signed certificate in under a second, because the server has no clock of its own to compare against (a late joiner legitimately syncs a long history at once, so a plain rule would reject honest players). The server rejects impossible histories, not forged ones. A stronger design (not built) records when the server first saw the account and certifies only after a real waiting period, with each later snapshot's gain bounded by real elapsed time.
- Abuse limits (`@fastify/rate-limit`, `trustProxy` on): join 5 per hour per client address, username check 30 per minute, sync 30 per minute per user, leaderboard 60 per minute. Safety nets that do not depend on the proxy header: a service-wide ceiling of 300 joins per hour, a per-address ceiling of 120 sync or badge requests per minute applied before the body is read (so made-up bearers cannot each get a fresh bucket), and a 30-second request timeout. Any `NODE_ENV` other than `development` or `test`, and any Railway deployment, counts as production (no throwaway storage, no random signing key); a signing key with fewer than 10 different characters is refused. Client addresses are used by the limiter in memory only and are **never written to the database**; redact `authorization` in logs.
- Security: `@fastify/helmet` with a strict Content-Security-Policy (self only; the app uses self-hosted fonts and inline-free scripts), body size limit 1 MiB, `zod` validation on every body and query, constant-time secret comparison.
- Retention: data is kept until the user deletes it; say so on the join screen in one line.

## 10. Visual and motion design (JUDGMENT unless marked)

**Principle:** the color is the interface. Beauty comes from one large, true color, generous space, and motion that explains what happened. Everything else is quiet.

- **Stage:** the whole viewport background is the card's color (true color, no filter over it), with a very soft radial lightening at the top and a 3% grain overlay for richness. Controls sit on frosted-glass pills (blur plus a 14% tint chosen from the card's luminance), so the stimulus color itself is never obscured. The stimulus is the unmodified color across at least 55% of the screen (accuracy matters in a color game).
- **Type:** Fraunces (display; used for names and the badge) and Inter (interface), both variable, self-hosted via `@fontsource-variable`, Latin and Latin Extended subsets (names contain macrons and accents). No font requests to other hosts. Text color from `shared/oklab.ts` `bestTextColor` (at least 4.5:1).
- **As built after integration testing (MEASURED in the browser suite):** the stage lightening is shorter than first specified (ellipse 100% by 30% at the top, 12% white) so the unmodified stimulus is at least 66% of the screen with 4 pills at 390 by 844 (it was 53%); a test now enforces the 55% rule from 390 by 844 upward. Smaller phones (375 by 667, 320 by 568) were 47% and 42% before this change and were not re-measured. The wrong-answer caption is `clamp(32px, 11vw, 72px)`. From 700 px wide the pills are 68 px tall with 26 px type. The Done screen scrolls, has a two-column landscape layout under 520 px tall, and carries a fixed grain tile to hide gradient banding. The top bar sits above the Done screen (z-index 25, below sheets) so Stats, Leaderboard and Badge stay reachable once a day is finished.
- **Known behavior:** a tap during the 450 ms reveal (new color already visible, pills not yet answerable) is ignored by design, so a person who taps at that instant must tap again. Opening the answer window earlier is a product choice left open.
- **Layout (portrait phone first):** top strip with a hair-thin progress arc and one small icon (stats); centre empty except a one-time hint on the very first card; answer buttons in the bottom thumb zone, each at least 56 px tall, 12 px apart, names may wrap to two lines. Landscape and desktop: stimulus left, buttons right, same behavior.
- **Correct feedback (total hold 750 ms, then auto-advance):** tapped pill fills solid and a check draws on (stroke, 280 ms); other pills fall to 25% opacity and sink 8 px; a ring ripples from the tapped pill outward (scale 0 to 2.2, opacity .5 to 0, 700 ms, ease-out); 12 small particles in tints of the card's own hue rise and fade (600 ms); the stage breathes (scale 1, 1.03, 1; spring stiffness 260, damping 18); optional haptic 12 ms.
- **Incorrect feedback (hold 1,600 ms so the correct name can be read, then auto-advance):** tapped pill shakes (3 swings of 10 px, 320 ms), dims, and a cross draws on; the correct pill gains a pulsing 2 px outline and scales to 1.03; the other pills fade; a large caption "It is <name>" fades in over the stage; optional haptic pattern 20, 40, 20 ms.
- **Never rely on color alone** for right or wrong: always an icon, a shape change, motion and a polite live-region announcement ("Correct" or "Not quite. It is <name>"). This matters for red-green color-vision deficiency, which is why feedback must not be red and green only.
- **Advance:** the next color expands from the tapped pill's position as a circular reveal (clip-path, 450 ms, cubic-bezier(.2,.8,.2,1)); pills slide in with a 40 ms stagger. Animate only `transform`, `opacity` and `clip-path`. Target 60 frames per second on a mid-range phone.
- **Reduced motion** (`prefers-reduced-motion`): no shake, ripple, particles or reveal; a 150 ms cross-fade; icons appear without drawing; hold times unchanged.
- **Sound and haptics:** off by default, one toggle each in the stats sheet. iOS Safari does not support the Vibration API, so haptics are best effort on Android.
- **First run:** no onboarding. First card appears at once; one faint hint line, "Tap the name of this color", disappears after the first answer.
- **Session end:** the last color dissolves into a calm gradient; text "Done for today", how many colors return tomorrow, and the next milestone as a progress ring. One optional button "Learn 10 more" (extra new cards, a single tap, never required).
- **Stats sheet (one tap):** three rings (Daily clear, Weekly clear, Monthly clear) as counts out of `deckSize`, day streak, accuracy, the next milestone, an honest estimate of days to Level 3 labelled as an estimate, then rows for Leaderboard, Badge (locked preview showing how far you are until Level 3), Credits, Sound, Haptics.
- **Level-up moments:** Level 1, 2 and 3 each get a short full-screen celebration (confetti in the deck's own colors, 2.5 s, auto-dismiss, no tap needed).
- **Leaderboard sheet:** three segmented tabs (Overall default, Weekly, Monthly) plus Daily; pinned "You" row; join step appears only when needed (username with live availability, one consent toggle with a one-line explanation of what is shared and how to delete it, one button).
- **Badge studio** (unlocks at Level 3, preview before): a swipeable carousel of six styles with the user's real numbers on each: **Classic** (ivory, ink and a seal; Fraunces; "for the traditionalist"), **Neon** (night gradient glow; "for the night owl"), **Regal** (deep jewel tones and gold foil; "for the connoisseur"), **Playful** (confetti blobs and rounded type; "for the joyful"), **Minimal** (one color field, thin type; "for the purist"), **Retro** (70s stripes, warm palette; "for the nostalgic"). Content on every style: title, colors memorized, memory span in days, deck name, date earned, display name, and certificate serial with a QR code **only** when verified by the server; otherwise the line "Self-reported" in place of "Certified". Export PNG 1080 by 1080 and 1200 by 630 via canvas, Web Share API with download fallback, alt text included.
- **Accessibility:** WCAG 2.2 level AA for everything except the stimulus color itself; full keyboard support (1 to 4 answer, Escape closes sheets); focus rings; screen-reader labels on every control; honest note that a color-naming game cannot be fully equalised for color-vision deficiency, with an optional Settings toggle to show a lightness hint.
- **Performance budget:** initial JavaScript at most 180 KB gzip, deck 53 KB gzip, first contentful paint under 1.5 s on a mid-range phone over fast 3G is a goal, not a measured claim until measured. Measured deck size as shipped: 177,853 bytes raw, 67.8 KB gzip, 56.1 KB brotli (it carries ids and the attribution text; the earlier 53 KB figure was for the slim `[name, hex, tier, family]` format).
- **PWA:** web app manifest, icons, and a small hand-written service worker (cache-first for hashed assets, stale-while-revalidate for `deck.json`, network only for `/api`), so play works offline.

## 11. Verification the build must run itself

Typecheck and unit tests; a Playwright suite that (a) plays 10 cards counting input events and asserts exactly 10 taps and zero before the first card, (b) asserts correct and incorrect animation classes or attributes appear before the next card, (c) fast-forwards the clock to check scheduling on the real UI, (d) exercises join, sync and leaderboard against the real server with PGlite; screenshots at 390 by 844, 820 by 1180 and 1440 by 900, which the builder looks at and fixes; and an independent adversarial review. Report only what was actually run.

## 12. Open items

- Registry names are blocked on the register's Terms of Service until written permission exists (section 4).
- `docs/REBUILD_PROMPT.md` is the reusable prompt distilled from this document.
- `TRUST_PROXY` hop count on Railway is unverified (section 9).
- Certificates and leaderboard places can be forged with one request (section 9); a real-time observation rule is the recommended next step.
- "Out of the queue" is read as current streak, not due date; a player who stops playing keeps their rank until they sync again. Overall and Monthly boards have the same ordering. Viewing the leaderboard is gated in the interface only; the API serves consenting players' rows to anyone.
- No account recovery: a player who clears browser data cannot delete or change the account, and there is no retention or inactive-account purge.
- A tap during the 450 ms reveal is ignored (section 10).
- The strict "no cards due for 30 days" state is not measured or shown in the app.
- 45 deck names flagged in `data/reference/review_flags_bestof.tsv` have not been read by a human.
- Regal badges are the only style whose QR does not decode at 50% scale (they decode at 70% and at full size).
- Verified by me on 2026-12-23/24 (MEASURED): typecheck clean; 768 unit tests in 63 files; production build (initial JavaScript 132.8 KB gzip of a 180 KB budget, deck 67.8 KB gzip); browser suites on Chromium only: game 45 passed and 13 project-specific skips, social 50 passed and 10 skips, 0 failed (Pixel 7 emulation and 1440 by 900 desktop). An independent three-lens review found one blocker (a validator loop that one request could use to stall the server for tens of seconds) plus important gaps; the fixes are covered by tests.
- Not run by anyone: Docker image build, real Postgres or Railway deploy, Safari, Firefox, real devices, sound and vibration by ear or hand, screen readers, QR scanning with a phone camera.
