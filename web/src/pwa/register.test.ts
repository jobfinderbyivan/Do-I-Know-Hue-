// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, shouldRegister } from './register';

describe('service worker registration', () => {
  const nav = { serviceWorker: { register: vi.fn(() => Promise.resolve()) } } as unknown as Navigator;

  it('registers only in production builds, never in development or e2e mode', () => {
    expect(shouldRegister({ PROD: true, MODE: 'production' }, nav)).toBe(true);
    expect(shouldRegister({ PROD: false, MODE: 'development' }, nav)).toBe(false);
    expect(shouldRegister({ PROD: true, MODE: 'e2e' }, nav)).toBe(false);
    expect(shouldRegister({ PROD: true, MODE: 'production' }, {} as Navigator)).toBe(false);
    expect(shouldRegister({ PROD: true, MODE: 'production' }, undefined)).toBe(false);
  });

  it('calls navigator.serviceWorker.register("/sw.js") once the page has loaded (production only)', () => {
    const register = vi.fn(() => Promise.resolve());
    const fake = { serviceWorker: { register } } as unknown as Navigator;
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
    registerServiceWorker({ PROD: false, MODE: 'development' }, fake);
    expect(register).not.toHaveBeenCalled();
    registerServiceWorker({ PROD: true, MODE: 'production' }, fake);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });
});
