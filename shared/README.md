# shared/

Pure TypeScript for both the browser and the server: no DOM, no Node APIs, no clock except the default argument of `todayLocal()`. Import everything from `shared/index.ts`. Rules live in `docs/DECISIONS.md` (section numbers below).

| Module | What it gives you |
|---|---|
| `types.ts` | `CardState`, `Deck`, `Progress` (schema v1), `Question`, `SessionPlan` |
| `dates.ts` | `todayLocal(now?)` (day rolls over at 04:00 local), `addDays`, `daysBetween`, `isISODate` (section 5) |
| `rng.ts` | `mulberry32`, `rngFromString`, `int`, `pick`, `shuffle` (seeded; nothing calls `Math.random`) |
| `scheduler.ts` | `answer(card, correct, today)`, `intervalDays`, `isDue`, `queueOf`, `LAPSE_DROP` (one constant; Infinity = reset) |
| `stages.ts` | `queueCounts`, `countsOut` (current streak), `latchLevels` (on `best`), `memorySpanDays`, `monthProven`, `milestones`, `nextMilestone` |
| `progress.ts` | `createProgress`, `applyAnswer` (immutable; pass the deck to latch levels), `deriveStats` (leaderboard payload), `checkDeck` / `rebaseProgress` |
| `session.ts` | `beginDay` (stores the day's new-card quota), `buildSession`, `remainingToday`, `isDoneToday`; B=150, r=30, F=5, 250 reviews per day |
| `quiz.ts` | `buildQuizIndex(deck)` once, then `makeQuestion(index, deck, cardId, rng)`; `checkQuestion` re-verifies a question |
| `oklab.ts` | `hexToOklab`, `oklabDistance`, `contrastRatio`, `bestTextColor`, `overlayTint` |
| `validate.ts` | `validateSnapshot(progress, deckSize, serverToday, previous?)` for the server: plausibility checks, not tamper-proofing |
| `username.ts` | `normalizeUsername`, `validateUsername` (a heuristic screen; see the header comment) |
| `badge.ts` | `BADGE_STYLES`, `buildBadgeData` (honest wording only: self-reported unless verified, "official" only if the deck is) |
| `deck.ts` | `deckFromFile`, `deckIndex`, `cardById` |

Typical app flow (all functions are pure; the caller saves what they return):

```ts
const today = todayLocal();
let progress = beginDay(rebaseProgress(saved, deck), deck, today);      // save it: the quota must survive a reload
const plan = buildSession(progress, deck, today, rngFromString(`${deck.manifest.deckId}:${today}`));
const index = buildQuizIndex(deck);                                      // once per deck
for (const id of plan.ids) {
  const q = makeQuestion(index, deck, id, rngFromString(`${today}:${id}`));
  progress = applyAnswer(progress, id, userPickedCorrect, today, deck);  // pass the deck so levels can latch
}
```

Notes
- `Progress.cards` is sparse: a missing entry is a fresh card. `newToday.date === ''` means the quota is not computed yet.
- A wrong answer is due tomorrow and never reappears the same day. Same-day repeats and a clock moved backwards are ignored (`applyAnswer` returns the same object).
- `makeQuestion` never widens a distance band silently: see `widened`, `widenSteps`, `leakGuardRelaxed`, `sharedWordRelaxed` on the `Question`.
- Tests sit beside the code; the 27 scheduler vectors are in `__fixtures__/scheduler-vectors.json`. `__fixtures__/reference-deck.ts` uses Node `fs` and is test-only.
