# Prompt: rebuild "Do I Know Hue" from scratch

Paste everything below the line into a fresh Claude Code session in an empty repository. It encodes the decisions made and verified while building this project once (details and evidence: `docs/DECISIONS.md`, `docs/research/`).

---

You are rebuilding a color-learning game as an installable web app plus a small Node server. Work autonomously. Ask the user only when you are blocked by something only they can decide or approve. Decide everything else, write the decision down in `docs/DECISIONS.md`, and keep going.

## 1. What to build

A one-tap flashcard game that teaches color names. The player sees a color (the whole screen is that color) and taps its name. The card then moves on by itself. A spaced-repetition schedule brings each color back at growing intervals. When every color is truly learned the player can export a "Certified Color Knower" badge. A leaderboard, hosted on Railway, ranks players by how many colors are out of their queues.

The idea comes from the iOS app HueKnew (https://github.com/atomantic/HueKnew), which is licensed for personal, non-commercial use only, with the same restriction passed to derivatives and a ban on publishing through marketplaces or commercial distribution platforms. So this is a **clean-room, idea-only remake**: do not copy any of its code, text, color descriptions, images or dataset, do not name the product HueKnew, and do not read its source while writing yours. Write from this specification only.

## 2. North-star metric: the fewest user interactions

| Moment | Target |
|---|---|
| Opening the app to the first card | 0 taps (no menu, no onboarding, no account, no permission prompt) |
| Answering a card | exactly 1 tap on a name (keyboard 1 to 4 also works); no Next, Flip or Confirm |
| Card to card | 0 taps: auto-advance after the feedback animation |
| Seeing stats | 1 tap |
| Joining the leaderboard | once: type a username and flip one consent switch and press one button |
| Choosing and exporting a badge | swipe a live-preview carousel, then 1 tap |

Write an automated browser test that plays 10 cards and asserts exactly 10 taps and zero before the first card. For reference, the original app needs 2 taps to reach the first question and 3 taps per answer (31 taps for 10 cards).

## 3. Visual and motion design (the color is the interface)

- Full-viewport true color as the stage; frosted-glass answer pills in the thumb zone; the stimulus color is never tinted or covered. Self-hosted variable fonts (a display serif such as Fraunces and Inter), Latin and Latin Extended (names have accents and macrons). Text color chosen for at least 4.5:1 contrast.
- Correct: pill fills, a check draws on, a ring ripples out, a few particles in tints of the card's own hue, the stage breathes; hold about 750 ms. Wrong: the pill shakes and dims, a cross draws on, the correct pill gets a pulsing outline and the correct name appears large; hold about 1,600 ms so it can be read. Then the next color expands from the tapped pill as a circular reveal (about 450 ms). Animate only transform, opacity and clip-path.
- Never rely on color alone for right or wrong (icon, shape, motion and an `aria-live` message), because red-green color-vision deficiency is common. Provide a `prefers-reduced-motion` alternative. Sound off by default; haptics best effort.
- Session end: a calm "Done for today" screen with what returns tomorrow and a progress ring toward the next milestone. Optional "Learn 10 more".
- Level-up celebrations for each level. Everything usable offline (manifest, icons, small service worker).

## 4. The deck and the very easy first cards

- Card count is **data-driven**: never hard-code a number such as "6,000+".
- Start with the 11 basics in this fixed order: Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey (they are not the lowest-scoring cards under any reasonable score, so the order must be an explicit rule). Then names built from basic color words, then quartiles of a difficulty score (name length, word rarity, whether the name contains a color word, accents, and how isolated the color is). Never show the same color family more than once in the previous 3 cards.
- Question: show a color, offer 3 names for the first 15 cards and 4 afterwards. Distractors are chosen in Oklab distance: far apart and from other families at first, nearer later, never closer than 0.04 to each other, and never near-identical spellings.
- **Data source.** The user pointed to a register of 6,000+ names at color-register.org. It is a private commercial registry whose Terms of Service forbid robots, data mining and copying for third parties and forbid public or commercial use of its content without written permission. **Do not crawl or copy it without a written permission file from its owner.** Build with the open-licence list `color-name-list` (MIT, https://github.com/meodai/color-names, keep its LICENSE and show its attribution in the app) and make the deck builder source-agnostic so a permitted source can be swapped in. Never invent entries. Do not call the deck "official".

## 5. The scheduler (interpretation of the user's wording)

- Doubling ladder by consecutive correct answers `streak`: 2, 4, 8, 16, 32, 64 ... days, capped at 365. A wrong answer sets streak to 0, the card is due the next day, repeats every day until correct, then restarts at 2 days. A wrong card is not shown again the same day. (Keep the lapse rule in one constant; "streak minus 2" would cut taps by about 40% in simulation.)
- Dates are local calendar dates (`YYYY-MM-DD`), due when `due <= today`, and the day rolls over at 04:00 local time (a 24-hour rule is a day late across daylight-saving changes).
- New cards per day: `clamp(150 - dueToday, 5, 30)`, stored once per day; at most 250 reviews per day with the shortest interval first when catching up; a late correct answer still advances fully.
- Queues by cadence: Daily (streak 0), Weekly (streak 1 to 2), Monthly (streak 3 to 4), Resting (streak 5 and up).
- **Levels latch on each card's best-ever streak**, never on current state (reaching them "live" happened in 0 of 200 simulated runs): Level 1 = every card has best at least 1; Level 2 = at least 3; Level 3 "Certified Color Knower" = at least 5.
- **Be honest about "no cards for a month".** At Level 3 between 18% and 48% of a full deck is still due within 30 days (simulated), so never promise it. The badge states "every color recalled correctly five times in a row" and a **memory span** = the minimum over cards of the longest proven recall gap in days (16 typical, 30 or more is "Month-Proven").
- Simulation facts to show honest expectations: a 6,838-card deck reaches Level 3 around day 766 at about 7 minutes a day. The app must show milestones (the basics, first 100, 500, 1,000 ...) and never imply a quick finish.
- Write unit tests from published vectors: first correct, repeated correct, wrong from a high streak, wrong on a new card, correct after a lapse, late correct, the 365 cap, same-day repeat ignored, level latching.

## 6. Leaderboard, accounts and privacy

- Local-first: everything works offline with no account (IndexedDB).
- Opening the leaderboard shows the one-time join step: a unique username (case-insensitive, live availability, reserved words and a basic profanity screen) and an explicit consent switch, recorded with a time and policy version. No email, no password: a random secret generated on the device authenticates later syncs and only its hash is stored. The user can hide themselves or delete everything (a real hard delete).
- Rank by cards currently out of the queue at three stages (streak at least 1, 3, 5), deepest first. The server recomputes counts from validated card states and rejects impossible histories (streak too high for the elapsed days, invented card ids, future or pre-launch dates, too many new cards in a day, impossible totals, going backwards), crediting nothing from a tainted snapshot. Say plainly that this is plausibility checking, not tamper-proofing.
- Certificates: only users who joined get a signed serial and verification page; a local-only badge says "Self-reported" and never "Certified".

## 7. Server and Railway

One Railway service (Node 22, Fastify) serves the built front end and the JSON API; Railway Postgres stores users. Read `PORT` and bind `0.0.0.0`; `/health` that checks the database and is used as the Railway healthcheck; SQL migrations applied under an advisory lock at startup; `railway.json` with a Dockerfile builder; secrets only through Railway variables (never in git or chat). Strict Content-Security-Policy, rate limits, validated inputs, no client addresses stored. Local development uses PGlite so no database is needed. Write a click-by-click `docs/DEPLOY_RAILWAY.md` and mark anything you could not verify.

## 8. Verification you must run yourself

Typecheck; unit tests; a Playwright suite (tap budget, animation states before auto-advance, scheduling on the real UI with a fast-forwarded clock, join and sync and leaderboard against the real server); screenshots at 390x844, 820x1180 and 1440x900 that you look at and fix; an independent adversarial review of the scheduler, the validator and the server; a production-bundle check that test hooks are absent. Report only what you actually ran, and list what you could not verify.
