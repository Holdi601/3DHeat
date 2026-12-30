/**
 * Whether this page is a test run rather than somebody using 3DHeat: its problems are kept on the machine as always
 * (a test reads them there), but never sent. Until 2026-12-30 about nine in ten reports came from our own smoke
 * tests, probes and CI and hid the few real ones.
 *
 * - a browser driven by automation says so itself (`navigator.webdriver`), and a headless one in its user agent;
 * - the development server's page (`npm run dev`) is a developer's, not a user's.
 *
 * Nothing here goes by what a real user may have as well (software rendering, no graphics card, Linux, a local
 * address). The app's test runs are told by the app itself (`crash.rs`, `test_run`): their reports are kept as not to
 * be sent. A test of the sending sets `__HEAT3D_SEND_REPORTS__` on the page.
 */

export interface RunSigns {
  webdriver?: boolean;
  userAgent?: string;
  /** The page comes from the development server. */
  dev?: boolean;
  /** `__HEAT3D_SEND_REPORTS__`: sends all the same. */
  forced?: boolean;
}

/** Why it counts as a test run, or null for a person's. */
export function testRunOf(s: RunSigns): 'automation' | 'headless' | 'development' | null {
  if (s.forced) return null;
  if (s.webdriver) return 'automation';
  if (/\bHeadless/i.test(s.userAgent ?? '')) return 'headless';
  if (s.dev) return 'development';
  return null;
}

export function testRun(): ReturnType<typeof testRunOf> {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  return testRunOf({
    webdriver: nav?.webdriver === true,
    userAgent: nav?.userAgent,
    // Vitest's modules are "development" too; its own tests decide by the other signs.
    dev: import.meta.env?.DEV === true && import.meta.env?.MODE !== 'test',
    forced: (globalThis as { __HEAT3D_SEND_REPORTS__?: boolean }).__HEAT3D_SEND_REPORTS__ === true,
  });
}
