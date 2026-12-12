import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// FB12-R3: every problem becomes a report of its kind; the same one once a page load; noise never.
beforeEach(() => {
  vi.resetModules();
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('reportProblem', () => {
  it('keeps a report with the trail, once per problem', async () => {
    const cap = await import('./capture');
    const trail = await import('./trail');
    const { listReports } = await import('./reports');
    trail.noteAction('click', 'panel:settings');
    trail.noteLog('warn', 'something');
    expect(await cap.reportProblem('error', 'error', 'an uncaught error', new TypeError('x is undefined'))).toBeTruthy();
    expect(await cap.reportProblem('error', 'error', 'an uncaught error', new TypeError('x is undefined'))).toBeNull();
    const [kept] = await listReports();
    expect(kept.report.kind).toBe('error');
    expect(kept.report.actions?.[0]).toMatch(/click panel:settings$/);
    expect(kept.report.log).toMatch(/warn something/);
    expect(kept.report.appVersion).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('an allocation that failed is a memory report; browser noise is none', async () => {
    const cap = await import('./capture');
    const { listReports } = await import('./reports');
    await cap.reportProblem('error', 'error', 'x', new RangeError('Array buffer allocation failed'));
    expect((await listReports())[0].report.kind).toBe('memory');
    expect(await cap.reportProblem('error', 'error', 'x', new Error('ResizeObserver loop completed with undelivered notifications.'))).toBeNull();
  });
});
