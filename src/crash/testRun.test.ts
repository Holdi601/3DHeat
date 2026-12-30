import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testRunOf } from './testRun';

// 2026-12-30: 130 open reports, most of them from our own headless smokes, probes and CI.
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';

describe('a test run', () => {
  it('is an automated or headless browser, or the development server', () => {
    expect(testRunOf({ webdriver: true, userAgent: EDGE })).toBe('automation');
    expect(testRunOf({ userAgent: EDGE.replace('Chrome/', 'HeadlessChrome/') })).toBe('headless');
    expect(testRunOf({ userAgent: EDGE, dev: true })).toBe('development');
  });

  it('is never somebody using 3DHeat, whatever their browser or system', () => {
    for (const userAgent of [EDGE, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', undefined]) {
      expect(testRunOf({ webdriver: false, userAgent, dev: false }), userAgent).toBeNull();
    }
  });

  it('sends when a test of the sending asks for it', () => {
    expect(testRunOf({ webdriver: true, dev: true, forced: true })).toBeNull();
  });
});

describe('sending', () => {
  beforeEach(() => {
    vi.resetModules();
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps an automated browser\'s report here and never sends it; a person\'s is sent', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ issue: 4 }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', { webdriver: true, userAgent: EDGE, language: 'en' });
    const { keepReport, listReports, sendPending } = await import('./reports');
    await keepReport({ schema: 1, kind: 'error', severity: 'error', appVersion: '0.3.0+abcdef12', exception: { type: 'TypeError', message: 'x' } });
    await sendPending();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await listReports()).toHaveLength(1);
    vi.stubGlobal('navigator', { webdriver: false, userAgent: EDGE, language: 'en' });
    await sendPending();
    // Beside the question whether the relay can do more (`/hello`).
    expect(fetchMock.mock.calls.filter(([u]) => !String(u).endsWith('/hello'))).toHaveLength(1);
  });
});
