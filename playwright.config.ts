import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run against the REAL server (Fastify + in-memory PGlite) serving a web build made in "e2e" mode,
 * so the strict Content-Security-Policy, caching headers, API and the game are all exercised together.
 * Test hooks (window.__hue, ?today=, ?rng=, ?reset=1, ?fast=1) exist only in that e2e build (docs/DECISIONS.md section 11).
 *
 * E2E_PORT picks the port and the build folders (dist/e2e-<port>), so two runs can never overwrite each other's build:
 *   E2E_PORT=4173 npx playwright test --trace off tests/e2e/game.spec.ts
 */
const port = Number(process.env.E2E_PORT ?? 4173);
const webDir = `dist/e2e-${port}/web`;
const serverFile = `dist/e2e-${port}/server/index.js`;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  outputDir: `test-results/e2e-${port}`,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command:
      `npx vite build --config web/vite.config.ts --mode e2e --outDir ../${webDir} --emptyOutDir && ` +
      `npx esbuild server/src/index.ts --bundle --platform=node --format=esm --target=node22 --packages=external --outfile=${serverFile} && ` +
      `node ${serverFile}`,
    url: `http://127.0.0.1:${port}/health`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      PORT: String(port),
      HOST: '127.0.0.1',
      STATIC_DIR: webDir,
      PGLITE_DIR: 'memory',
      NODE_ENV: 'development',
      LOG_LEVEL: 'warn',
    },
  },
});
