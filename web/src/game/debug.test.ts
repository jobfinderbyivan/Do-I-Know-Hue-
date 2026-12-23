// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeResetParam, debugEnabled, installDebugHooks, NO_DEBUG, readDebugParams, type HueDebugHooks } from './debug';
import { createProgress } from '@shared/index';
import { realDeck } from '../test-support';

const hooks = (): HueDebugHooks => ({
  getProgress: () => createProgress(realDeck().deck, '2026-03-10'),
  getQuestion: () => null,
  getPhase: () => 'idle',
  getToday: () => '2026-03-10',
});

describe('debug hooks exist only in development and e2e builds', () => {
  afterEach(() => {
    delete window.__hue;
    vi.unstubAllEnvs();
  });

  it('debugEnabled: dev yes, e2e yes, production no', () => {
    expect(debugEnabled({ DEV: true, MODE: 'development' })).toBe(true);
    expect(debugEnabled({ DEV: false, MODE: 'e2e' })).toBe(true);
    expect(debugEnabled({ DEV: false, MODE: 'production' })).toBe(false);
    expect(debugEnabled({})).toBe(false);
  });

  it('in a production-like build every parameter is ignored and window.__hue stays absent', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('MODE', 'production');
    expect(debugEnabled()).toBe(false);
    expect(readDebugParams('?today=2026-01-01&rng=abc&reset=1&fast=1')).toEqual(NO_DEBUG);
    expect(installDebugHooks(window, hooks())).toBe(false);
    expect(window.__hue).toBeUndefined();
  });

  it('when enabled it parses the four parameters', () => {
    expect(readDebugParams('?today=2026-01-01&rng=abc&reset=1&fast=1', true)).toEqual({ today: '2026-01-01', rng: 'abc', reset: true, fast: true });
    expect(readDebugParams('', true)).toEqual({ today: null, rng: null, reset: false, fast: false });
  });

  it('rejects an impossible date and truncates a long seed', () => {
    expect(readDebugParams('?today=2026-02-30', true).today).toBeNull();
    expect(readDebugParams('?today=tomorrow', true).today).toBeNull();
    expect(readDebugParams(`?rng=${'x'.repeat(200)}`, true).rng).toHaveLength(64);
  });

  it('installs getProgress and getQuestion when enabled', () => {
    expect(installDebugHooks(window, hooks(), true)).toBe(true);
    expect(typeof window.__hue?.getProgress).toBe('function');
    expect(typeof window.__hue?.getQuestion).toBe('function');
    expect(window.__hue?.getProgress().schema).toBe(1);
  });

  it('consumeResetParam removes reset=1 from the address and keeps the other parameters', () => {
    window.history.replaceState(null, '', '/?reset=1&today=2026-01-01');
    consumeResetParam(window);
    expect(window.location.search).toBe('?today=2026-01-01');
  });
});
