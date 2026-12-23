import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Unit tests live next to the code they test. End-to-end tests live in tests/e2e (Playwright) and are excluded here.
// A test file that needs a browser-like environment starts with:  // @vitest-environment jsdom
export default defineConfig({
  resolve: { alias: { '@shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
  test: {
    environment: 'node',
    include: ['shared/**/*.test.ts', 'server/**/*.test.ts', 'scripts/**/*.test.ts', 'web/src/**/*.test.{ts,tsx}'],
    exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
    testTimeout: 30_000,
  },
});
