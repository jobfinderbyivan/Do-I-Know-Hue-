# Do I Know Hue: one image serves the built web app and the leaderboard API (docs/DECISIONS.md section 9).
# Two stages: "build" has every tool needed to compile; "runtime" keeps only what the server needs to run.

# ---- build stage: install everything, build the deck, the web app and the server bundle ----------------------------
FROM node:22-slim AS build
WORKDIR /app

# Copy the dependency manifests first so this layer is cached until they change.
COPY package.json package-lock.json ./
# --include=dev: the build tools (tsx, vite, esbuild) are devDependencies, whatever NODE_ENV the platform sets.
RUN npm ci --include=dev

COPY . .
# npm run build = build:deck (deck.json) + build:web (dist/web) + build:server (dist/server/index.js)
RUN npm run build
# Drop devDependencies so only runtime packages (fastify, pg, zod, pglite ...) are copied to the final image.
RUN npm prune --omit=dev

# ---- runtime stage: small, non-root ---------------------------------------------------------------------------------
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# package.json is needed at run time: it holds "type": "module", which makes dist/server/index.js load as ESM.
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# The server applies these SQL files at start-up (server/src/db/migrate.ts finds them next to dist/).
COPY --from=build --chown=node:node /app/server/migrations ./server/migrations

# The official node images ship an unprivileged "node" user (uid 1000).
USER node

# No PORT is set here: the platform injects it and the server reads process.env.PORT (default 8787 when run by hand).
# EXPOSE is documentation only.
EXPOSE 8787

# Railway runs its own healthcheck (railway.json: healthcheckPath /health). Whether it also reads this instruction is
# UNVERIFIED; it is harmless either way and helps `docker run` users. Node 22 has fetch built in.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# `node` directly (same command as `npm start`): npm would sit in between and may not pass SIGTERM on, and the server
# needs SIGTERM to shut down gracefully.
CMD ["node", "dist/server/index.js"]
