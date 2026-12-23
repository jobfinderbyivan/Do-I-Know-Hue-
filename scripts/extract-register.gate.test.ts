import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isLoopbackHost, runCli } from './extract-register';

// The register's Terms of Service forbid data mining, robots and copying for third parties without written permission.
// These tests prove the extractor refuses to touch a real host unless that permission is supplied, and never calls fetch.

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'orcn-gate-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('written-permission gate', () => {
  it('refuses --probe and --crawl against a real host and makes no request', async () => {
    for (const action of ['--probe', '--crawl']) {
      const dir = tmp();
      const lines: string[] = [];
      const realFetch = globalThis.fetch;
      let called = 0;
      globalThis.fetch = (async () => {
        called += 1;
        throw new Error('network must not be used');
      }) as typeof fetch;
      try {
        const code = await runCli([action, '--terms-reviewed', '--base-url', 'https://color-register.org', '--data-dir', dir], { out: (l) => lines.push(l), env: {}, root: dir });
        expect(code).toBe(5);
        expect(lines.join('\n')).toMatch(/REFUSED/);
        expect(called).toBe(0);
      } finally {
        globalThis.fetch = realFetch;
      }
    }
  });

  it('refuses when the permission file is missing or trivially empty', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'p.txt'), 'ok');
    for (const args of [['--written-permission', 'nope.txt'], ['--written-permission', 'p.txt']]) {
      const lines: string[] = [];
      const code = await runCli(['--probe', '--base-url', 'https://color-register.org', '--data-dir', dir, ...args], { out: (l) => lines.push(l), env: {}, root: dir });
      expect(code).toBe(5);
    }
  });

  it('recognises loopback hosts (our synthetic servers) and nothing else', () => {
    expect(isLoopbackHost('http://127.0.0.1:8080')).toBe(true);
    expect(isLoopbackHost('http://localhost:3000')).toBe(true);
    expect(isLoopbackHost('https://color-register.org')).toBe(false);
    expect(isLoopbackHost('https://color-registry.org')).toBe(false);
    expect(isLoopbackHost('https://127.0.0.1.evil.example')).toBe(false);
  });
});
