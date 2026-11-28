# Do I Know Hue: build decisions (authoritative)

Every build agent and every future contributor follows this document. Where it says CALCULATED the number came from running code (see `docs/research/`); INFERENCE means a design judgment, not evidence.

## 1. What this is

A one-tap color-name flashcard game. You see a color, you tap its name, the color moves on by itself. A spaced-repetition schedule brings each color back at growing intervals. Finish the whole deck and you can export a "Certified Color Knower" badge. A leaderboard (hosted on Railway) ranks players by how many colors they have out of their queues.

It is an **idea-only remake** of the iOS app HueKnew (https://github.com/atomantic/HueKnew). HueKnew's licence allows personal, non-commercial use only and requires derivatives to carry the same restrictions. Therefore:

- **Clean-room rule.** Do not copy any HueKnew code, UI text, color descriptions, images, screenshots, icons, or its `colors.tsv` dataset. Reimplement only the general idea (learn color names by quiz) from this written specification. Do not name the product HueKnew.
- Nothing in `/home/user/atomantic/hueknew` may be copied or imported into this repository.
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
| Open leaderboard (already joined) | 1 | |
| Join leaderboard (one time) | type username + 1 tap | One screen: username field with live availability, one consent toggle, one button. Opening the leaderboard is the only thing that triggers it. |
| Choose and export a badge | 2 | Swipe the live-preview carousel to choose (swiping is not a tap), then tap Export. |

An automated end-to-end test must assert this budget by counting input events.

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
- **Final step (needs the user's network approval):** the user pointed to a register of 6,000+ colors at `https://color-register.org/color/` (note: their attached spec says `color-registry.org`, a different domain; neither could be reached from the build container). `scripts/extract-register.ts` probes the site, checks robots rules and terms, crawls politely (at most 1 request per second, identifying user agent, resumable cache), validates, and writes the raw records. `scripts/build-deck.ts --source register` runs the same tiering pipeline over them. Never fabricate entries. Report advertised versus retrieved counts. Use the word "official" in the product only if the register's publisher is identifiable and allows it.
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

**Levels are latched on each card's best-ever streak (`best`), never on current state**, because the live reading (every card at the threshold at the same moment) was reached in 0 of 200 simulated runs (CALCULATED):

- **Level 1, Daily Clear:** every card has `best >= 1`.
- **Level 2, Weekly Clear:** every card has `best >= 3`.
- **Level 3, Certified Color Knower (beat the game):** every card has `best >= 5`.
- Bonus label **Month-Proven:** the minimum over cards of the longest proven recall gap is at least 30 days.

**Honesty rule.** Do not claim "no cards for a month". At Level 3, between 18% and 48% of the deck is still due within 30 days (CALCULATED). The truthful claim is: "every color recalled correctly five times in a row", with **memory span = the minimum over cards of the longest proven recall gap in days** (16 days typical at Level 3, 32 or more when Month-Proven). The badge shows that number.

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

## 9. Open items (to be filled in as the build proceeds)

See `docs/REBUILD_PROMPT.md` for the full prompt and `docs/research/` for the evidence.
