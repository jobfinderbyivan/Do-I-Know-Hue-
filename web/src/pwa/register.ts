/**
 * Service worker registration (docs/DECISIONS.md section 10, "PWA"). Production builds only: in development a
 * worker would serve stale files, and in the `e2e` mode it would hide requests from the test runner's routing.
 */

interface RegisterEnv {
  PROD?: boolean;
  MODE?: string;
}

export function shouldRegister(env: RegisterEnv, nav: { serviceWorker?: unknown } | undefined): boolean {
  return env.PROD === true && env.MODE !== 'e2e' && !!nav && 'serviceWorker' in nav;
}

export function registerServiceWorker(env: RegisterEnv = import.meta.env, nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): void {
  if (!shouldRegister(env, nav) || !nav) return;
  const register = (): void => {
    void nav.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
