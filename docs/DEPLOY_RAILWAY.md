# Deploying Do I Know Hue on Railway

This guide puts the game and its leaderboard on the internet with Railway (a hosting company). You need no server skills. It takes about 20 minutes.

What you end up with: **one Railway service** (the game's web pages plus the leaderboard programme, built from this repository by the `Dockerfile`) and **one Railway PostgreSQL database** (where leaderboard players, their progress and certificates are stored).

How to read the labels in this guide:

- **VERIFIED** means the statement was read on a Railway documentation page on 2026-12-23 (links in section 9) or run on this computer.
- **UNVERIFIED** means it comes from memory, a search snippet or reasoning, and I could not see it on a Railway page or in a live Railway dashboard. Button names that are UNVERIFIED may be worded a little differently on your screen. Look for the closest match.

## 0. Read this first: `railway.json` may be ignored

The repository contains a `railway.json` file (it asks for the Dockerfile builder, the `/health` check and restart-on-failure). Railway's own documentation now says "Config as Code is deprecated", that "New services cannot opt into Config as Code", and that existing files keep working only for services that already use them until **2027-01-01** (VERIFIED, pages in section 9). So **assume a new Railway service does not read `railway.json`.** That is why the steps below also set the one setting that matters (the health check path) by hand in the dashboard. Nothing breaks either way.

What does not depend on `railway.json`: Railway looks for a file named exactly `Dockerfile` at the top of the repository and uses it (VERIFIED: "will look for and use a `Dockerfile` at the root of the source directory"; the build log then says "Using detected Dockerfile!").

Railway's replacement is "Infrastructure as Code" (a `.railway/railway.ts` file). This project does not use it yet.

## 1. What you need before you start

1. A **GitHub** account with this repository pushed to it (the `Dockerfile` must be in the top folder of the repository).
   The code must be on the branch Railway deploys. The work was done on the branch `claude/hueknew-rebuild-spaced-rep-43rl51`. Either open a pull request from it into your default branch on GitHub and merge it, or choose that branch in the Railway service's Settings (look for the branch setting in the Source section; the exact label is UNVERIFIED).
2. A **Railway** account, signed in with GitHub (railway.com).
3. A way to make a random secret on your own computer (step 2 below). Either `openssl` (already installed on macOS and Linux, and in "Git Bash" on Windows) or Node.js (already needed for this project).

## 2. Make the signing key (do this on your computer, not in a chat)

`BADGE_SIGNING_KEY` is a long random secret. The server uses it to sign certificates, so a certificate cannot be faked or edited later. Anyone who knows it could forge certificates, so it must never go into git, a chat, a screenshot or an email.

**On a phone with no terminal:** use your password manager's password generator, set it to 64 characters, letters and digits only (no symbols), copy the result and keep it in the manager. Never type it into a chat. **On a computer,** run **one** of these in a terminal (they print 64 random characters):

```
openssl rand -hex 32
```

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy the output into your password manager right away. Railway can hide a variable's value after you save it, so this copy may be your only one (see step 5). **If you ever lose it or change it, every certificate issued so far stops verifying** (tested: a different key verifies nothing), so do not change it casually.

## 3. Create the project from your GitHub repository

1. Open the Railway dashboard and click **New Project**. (VERIFIED)
2. Choose **GitHub repo**. (VERIFIED) If Railway asks, allow it to read your repositories.
3. Search for this repository and click it. (VERIFIED)
4. Choose **Add variables**, *not* "Deploy Now". (VERIFIED: the quick-start page offers "Deploy Now" or "Add variables"; with "Add variables" you click **Deploy** at the top of the canvas to start the first deployment.) Choosing "Add variables" lets you finish setting up before the first build.
5. You land on the **Project Canvas**: a board showing one box for your service.

## 4. Add the PostgreSQL database

1. On the Project Canvas click **+ New**, or press `Ctrl + K` (Windows, Linux) or `Cmd + K` (Mac). (VERIFIED: the PostgreSQL page names exactly these two ways.)
2. Choose the database option and then **PostgreSQL**. (UNVERIFIED wording: the documentation does not name the menu entries.)
3. A second box appears on the canvas. Its name is probably **Postgres**. (UNVERIFIED: the page does not state the default name. Look at the box and use its exact name in step 5. Capital letters matter.)

## 5. Give the game service its settings (Variables)

Click the box of your **game service** (the one from GitHub, not the database), then open its **Variables** tab. (VERIFIED: "Open a service's Variables tab and click New Variable".) Add these three variables, one by one with **New Variable**:

| Name | Value | Why |
|---|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Tells the game where its database is. |
| `BADGE_SIGNING_KEY` | the 64 characters from step 2 | Signs certificates. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `10` | Lets the old version finish its requests for 10 seconds before Railway stops it. |

About `DATABASE_URL`, the question people ask most: **does Railway fill it in automatically?** As far as the documentation shows, **no**. The database's own box has a `DATABASE_URL` variable (VERIFIED: the PostgreSQL page lists it), but the game service gets one only if you add a *reference variable* that points to it, and the variables page shows exactly this pattern (VERIFIED: "go to the service that needs the connection string and add a variable such as `DATABASE_URL=${{ Clickhouse.DATABASE_URL }}`"). I did not click through a live dashboard, so if your game service already shows a `DATABASE_URL`, check that its value looks like `${{ ... }}` and not an empty or old value (several Railway forum threads report empty or stale references: search results, not opened).

Tips for the reference variable:

- Replace `Postgres` with the exact name of your database box if it differs. When you type `${{` in the value field, Railway offers an autocomplete list (VERIFIED: "an autocomplete dropdown in both the name and value fields to help create reference variables"). Choosing from the list avoids typos.
- The game and the database must be in the same project and environment so the private network name works (reported by forum threads: search results, not opened).
- Do **not** use the "public" database address here; it is for connecting from your own computer and would send your players' data over the public internet and cost network fees (forum threads: search results, not opened).

Seal the signing key: next to `BADGE_SIGNING_KEY` open the three-dot menu and choose **Seal**. (VERIFIED: sealed values are hidden in the dashboard and cannot be un-sealed, but are still given to the running service.) Only do this after you saved the key in your password manager.

You do **not** need to set `PORT` or `NODE_ENV`: Railway provides `PORT` (VERIFIED: "Railway will inject a `PORT` environment variable") and the Dockerfile sets `NODE_ENV=production`. In production the server refuses to start unless `DATABASE_URL` and `BADGE_SIGNING_KEY` are set, and says which one is missing in the deployment log.

Railway does not apply variable changes at once: they appear as "staged changes" that you must review and deploy (VERIFIED).

## 6. Set the health check, then deploy

1. Click the game service, then **Settings**. Find the **Healthcheck** section (the documentation says "In your service settings" and describes an HTTP type that "requests a path, such as `/health`"; the exact tab position is UNVERIFIED).
2. Choose the HTTP type and enter the path `/health`. Set the timeout to `120` seconds if there is a field for it. (The default is 300 seconds, VERIFIED.)
3. Click the **Deploy** button at the top of the canvas to apply the staged changes and start the build. (VERIFIED)
4. Watch the deployment log. The build runs the `Dockerfile`: it installs packages, builds the colors deck, the web app and the server, then starts the server. The first build usually takes a few minutes (UNVERIFIED estimate).
5. Railway waits for `/health` to answer 200 before it moves traffic to the new version (VERIFIED). `/health` answers 200 only while the database answers.

What a healthy start looks like in the log (one line each): `database: pg; migrations applied: 1`, `deck loaded`, `Server listening at ...`. On the first deployment `migrations applied: 1` means the database tables were created. Later deployments say `migrations applied: 0, already applied: 1` (or higher).

## 7. Check that it works

1. In the game service open **Settings**, find **Networking** then **Public Networking**, and click **Generate Domain**. (VERIFIED) You get an address like `something.up.railway.app`.
2. Open `https://<your-address>/health`. You should see `{"ok":true}`.
3. Open `https://<your-address>/` for the game itself, and `https://<your-address>/api/leaderboard`. The leaderboard answers with `"total":0` and an empty list until someone joins.
4. Open the game on your phone, join the leaderboard with a username, and play a few cards. Then reload `/api/leaderboard`: your name should appear after the app's next sync.

5. **Check the join limit (needs a computer with `curl`; on a phone skip it and treat the limit as unproven).** The join limit keys on the client address, and how Railway passes that address is UNVERIFIED. From your computer run:
   `for i in 1 2 3 4 5 6 7; do curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<your-address>/api/join -H 'Content-Type: application/json' -H "X-Forwarded-For: 203.0.113.$i" -d '{}'; done`
   Expected when the setting is right: seven answers of `400` before the limit and then `429`; what matters is that after about five requests from your real address you start seeing `429`. If all seven answer `400` (a made-up address got its own counter), set `TRUST_PROXY` to a number of proxy hops (try `1`) and test again. Even if the check fails, the service-wide ceiling of 300 joins per hour still applies.

If something is wrong, see section 10.

## 8. Optional: your own domain name

1. Game service, **Settings**, **Networking** (Public Networking), click **+ Custom Domain**. (VERIFIED)
2. Type your domain, for example `hue.example.com`. Railway shows a **CNAME** record and a **TXT** record. (VERIFIED)
3. At the company where you bought the domain, create **both** records exactly as Railway shows them. (VERIFIED) A bare domain with no `www.` or other prefix (an "apex" domain) needs a DNS provider that supports CNAME flattening or ALIAS records. (VERIFIED)
4. Wait for the green check mark next to the domain. Railway then gets a free Let's Encrypt security certificate for it, normally within an hour. (VERIFIED) If you use Cloudflare's proxy, set its SSL/TLS mode to **Full** (not "Full (strict)"). (VERIFIED)
5. Add a variable `PUBLIC_URL` = `https://hue.example.com` (no slash at the end, no path) and deploy. Certificate links the server hands out (`verifyUrl`) will then always use your own domain. Without it they use whichever address the request came in on.

## 9. Sources read on 2026-12-23

All of these pages opened successfully when I fetched them:

- Config as Code reference (field names, deprecation): https://docs.railway.com/config-as-code/reference
- Config as Code page (deprecation, "New services cannot opt into Config as Code"): https://docs.railway.com/deploy/config-as-code
- Infrastructure as Code (the replacement): https://docs.railway.com/infrastructure-as-code
- Railway's JSON schema (field names and allowed values; `https://railway.com/railway.schema.json` redirects to `https://backboard.railway.app/railway.schema.json`): https://backboard.railway.app/railway.schema.json
- Dockerfile builds (a root `Dockerfile` is detected): https://docs.railway.com/builds/dockerfiles
- Health checks (default 300 s, `PORT`, hostname `healthcheck.railway.app`): https://docs.railway.com/deployments/healthchecks
- Variables (reference syntax, sealing, staged changes): https://docs.railway.com/variables
- PostgreSQL (how to add it, its variables): https://docs.railway.com/databases/postgresql
- Quick start (New Project, GitHub repo, Generate Domain): https://docs.railway.com/quick-start
- Domains (generate and custom domain, CNAME and TXT): https://docs.railway.com/networking/domains/working-with-domains
- Deployments reference (Rollback, SIGTERM, draining): https://docs.railway.com/deployments/reference
- Public networking limits (`X-Real-IP`, 15 minute request limit, 32 KB headers): https://docs.railway.com/networking/public-networking/specs-and-limits
- Volumes (deleted volumes are kept 48 hours): https://docs.railway.com/volumes/reference

About the database connection's encryption (TLS, Transport Layer Security): Railway's PostgreSQL page says only that the database runs from "Railway's SSL-enabled Postgres image" and does not say how a program should connect. Railway forum threads that I saw in search results (not opened) report a self-signed certificate and say the usual working setting is encryption without checking the certificate. The server therefore defaults to `DATABASE_SSL=auto`: encrypt without verifying the certificate, and fall back to plain only if the database says it has no SSL. Unit tests cover these decisions; I could not test against a real Railway database from here. If the log shows a TLS or "self signed certificate" error, set `DATABASE_SSL` to `require`. If it shows "does not support SSL", set it to `disable`.

## 10. When something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| Log says `Refusing to start in production: DATABASE_URL is not set` (or `BADGE_SIGNING_KEY`) | A variable from step 5 is missing or not deployed. | Add it, then click **Deploy** (changes are staged until you deploy). |
| `getaddrinfo ENOTFOUND` or timeouts for the database host | The reference points to nothing, or the two services are in different projects. | Re-create the reference by choosing it from the autocomplete list. |
| `self signed certificate` | TLS setting. | Set `DATABASE_SSL` to `require`. |
| Deployment never turns healthy | `/health` does not answer 200 in time. | Read the log. Check the path is exactly `/health`. |
| Players are told "too many requests" | Rate limits (join 5 per hour per address, name check 30 per minute, sync 30 per minute per player, leaderboard 60 per minute). | Normal; wait a minute. Keep the service at **one replica**: the counters are kept in the program's memory, so several replicas would each count separately. |
| Anyone can get round the join limit by sending their own `X-Forwarded-For` header | MEASURED in the browser test (tests/e2e/social.spec.ts, "abuse"): with `TRUST_PROXY=true` (the default) the server believes the first address in `X-Forwarded-For`, which a visitor can write himself, so every made-up address gets its own 5-joins-per-hour counter. A hop count counts from the proxy's side and cannot be forged that way. | After the first deploy test it from your computer: send seven join requests with different made-up `X-Forwarded-For` values (`curl -H 'X-Forwarded-For: 203.0.113.N' ...`). If the sixth and seventh are NOT answered with 429, set `TRUST_PROXY` to the number of proxies Railway really puts in front of the service (try `1`) and test again. If everybody then shares one counter, the number is too high: lower it. The default stays `true` because the hop count is UNVERIFIED and a wrong number would make the whole service share one counter. |
| Everyone shares one rate limit bucket, or the limits do not work | The server needs to read each visitor's address from the proxy header. Railway documents `X-Real-IP` for the client address and does not state how many proxies sit in front (UNVERIFIED hop count). | Set `TRUST_PROXY` to a number of hops (try `1`), or leave the default `true`. Addresses are never written to the database. |

## 11. Rolling back a bad release

1. Game service, **Deployments** tab. Open the three-dot menu of an older deployment that worked and choose **Rollback**. (VERIFIED that the deployment menu has Rollback and Redeploy and that Rollback "Redeploys the selected deployment" using that deployment's source code; the tab name is UNVERIFIED.)
2. Old deployments can disappear: ones older than your plan's retention "cannot be restored via rollback". (VERIFIED)
3. A rollback changes the code, not the database. The database tables are only ever added to by the migration files in `server/migrations`, so older code keeps working with newer tables (inference: today there is one migration and it only creates tables).
4. Whether a rollback also undoes variable changes: Railway's page does not say. Check the Variables tab afterwards. (UNVERIFIED)
5. A different way back: in GitHub revert the bad change and push; Railway builds the reverted code as a new deployment (inference from how GitHub deployments work).

## 12. Deleting data

- **A player's own data:** in the app, "delete my data" sends `DELETE /api/me`. It removes the player, their progress, their counts and their certificates in one step (tested: every row about them is gone and the certificate serial stops verifying). Nothing else needs to be done.
- **One player on request (you are the operator):** connect to the database and run `delete from users where username_key = 'their_name_in_lowercase';`. The related rows go with it automatically. To connect from your computer you need the database's public connection string: the `DATABASE_PUBLIC_URL` variable "appears only after you add Public Access" (VERIFIED) on the database. Remove Public Access again when you are done.
- **Everything, but keep the database:** `truncate users cascade;` empties the leaderboard, progress and certificates.
- **Everything, including the database:** delete the Postgres service on the canvas. Railway keeps a deleted *volume* for 48 hours and emails a restore link, then deletes it for good (VERIFIED for volumes in general; whether that exactly applies to the database service is UNVERIFIED).
- **Backups:** Railway's PostgreSQL page recommends regular backups and points to its Backups feature and point-in-time recovery (VERIFIED that it says so; which plans include them is UNVERIFIED). Backups hold player data too: deleting someone from the live database does not remove them from a backup.

The privacy promise shown in the app (one line on the join screen): data is kept until the player deletes it.

## 13. The settings the server understands

| Variable | Needed? | Meaning |
|---|---|---|
| `PORT` | Railway sets it | Port to listen on (8787 when run by hand). |
| `DATABASE_URL` | **Required** in production | PostgreSQL connection string. Without it (and not in production) the server uses PGlite, a small PostgreSQL stored in the `.pglite` folder, for local work. |
| `BADGE_SIGNING_KEY` | **Required** in production | At least 32 characters. |
| `NODE_ENV` | The Dockerfile sets `production` | Any value except `development` or `test` (and any Railway deployment) counts as production and makes the two variables above mandatory. A signing key with fewer than 10 different characters is refused. |
| `STATIC_DIR` | Optional | Folder with the built web app (default `dist/web`). |
| `PUBLIC_URL` | Optional | Public address for certificate links. |
| `DATABASE_SSL` | Optional | `auto` (default), `disable`, `require` or `verify`; `DATABASE_CA_CERT` holds a CA certificate in PEM text for `verify`. |
| `TRUST_PROXY` | Optional | `true` (default), `false`, or a number of proxy hops. Railway's docs name `X-Real-IP` for the client address and state no hop count (UNVERIFIED). A service-wide ceiling of 300 joins per hour and a per-address ceiling of 120 sync or badge requests per minute (applied before the request body is read) keep a wrong setting from meaning unlimited sign-ups. |
| `HOST` | Optional | Interface to bind (default `0.0.0.0`, which Railway needs). |
| `MIGRATIONS_DIR` | Optional | Folder with the SQL migration files (found automatically). |
| `PGLITE_DIR` | Optional | Local development database folder, or the word `memory`. Never used in production. |
| `LOG_LEVEL` | Optional | `info` by default. The device secret (the `Authorization` header) is never written to the log at any level. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Recommended | Railway sends SIGTERM (a polite "please stop") and by default kills the old version immediately (VERIFIED: 0 seconds). The server stops accepting new requests and finishes the current ones on SIGTERM; this setting gives it time. |

See `.env.example` in the repository for the same list in file form.

## 14. Honest limits of this deployment

- The Docker image was **not built with Docker** while writing this guide, because no Docker daemon was available. Instead the exact commands of the Dockerfile were run in a clean copy of the repository (`npm ci`, `npm run build`, `npm prune --omit=dev`) and the result was started with only production packages. The first real build happens on Railway.
- The database code was tested with PGlite (a real PostgreSQL engine compiled to WebAssembly) in memory. The `pg` driver path (`server/src/db/pg.ts`: connection pool, transactions, advisory lock, TLS fallback) was NOT run against any PostgreSQL server in this repository's tests; only its TLS decision functions have unit tests. Before relying on it, run `npx vitest run server --no-file-parallelism` with `TEST_DATABASE_URL` pointing at a scratch PostgreSQL if the test files support it (UNVERIFIED), or watch the first deploy's logs closely.
- Railway bills for usage. Check your plan and prices on railway.com. (UNVERIFIED: I did not look up prices.)
