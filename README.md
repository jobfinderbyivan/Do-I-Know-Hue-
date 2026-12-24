# Do I Know Hue

A one-tap color-name game. A color fills the screen, you tap its name, and the card moves on by itself. A spaced-repetition schedule (2, 4, 8, 16 days and so on) brings each color back. An optional leaderboard and a shareable "Color Knower" badge sit on top.

It is an idea-only remake of the iOS app HueKnew (personal, non-commercial licence); no code, text, images or data were copied from it. See `docs/DECISIONS.md` section 1.

## Run it

```
npm install
npm run dev          # web app on port 5173 and API on port 8787
npm test             # unit tests (vitest)
npm run typecheck
npx playwright install   # once; then the browser tests:
E2E_PORT=4173 npx playwright test --trace off tests/e2e/game.spec.ts
E2E_PORT=4174 npx playwright test --trace off tests/e2e/social.spec.ts
```

Run the two browser suites one after the other, not at the same time: the second one's build refuses to start while the first is building.

## Deploy

One Railway service plus Railway Postgres. Step by step, including what to type where and which secrets to make: `docs/DEPLOY_RAILWAY.md`.

## Where things are

| Path | What |
|---|---|
| `docs/DECISIONS.md` | The authoritative design, with what was measured and what was not |
| `docs/REBUILD_PROMPT.md` | A prompt that gets an AI assistant to rebuild this app from scratch |
| `shared/` | Scheduler, levels, quiz generator, validator (pure logic, tested) |
| `web/` | The game, the leaderboard screens and the badge studio |
| `server/` | Fastify API, PostgreSQL storage, certificate signing |
| `scripts/` | Deck builder and the (permission-gated) registry extractor |
| `tests/e2e/` | Browser tests against the real server under the strict Content-Security-Policy |
| `THIRD_PARTY_NOTICES.md` | Licences of the color list, fonts and libraries (also shown in the app's Credits) |

## Data and licences

The shipped deck (about 4,447 names) is built from the MIT-licensed `color-name-list`. The color registry at color-register.org is **not** used: its terms forbid copying without written permission (`docs/REGISTER_PERMISSION_REQUEST.md` is a draft request). This project's own licence has not been chosen yet; until the owner picks one, treat it as all rights reserved and non-commercial in spirit because of the HueKnew idea it is based on.
