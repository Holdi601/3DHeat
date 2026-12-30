import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrashReport } from './report';

// The tests load the modules themselves, half the viewer on a busy machine: more than vitest's 5 s.
vi.setConfig({ testTimeout: 90_000 });

// FB12-R3: what is sent, when it is tried again, and what is never sent.
const report = (o: Partial<CrashReport> = {}): CrashReport => ({
  schema: 1,
  kind: 'error',
  severity: 'error',
  appVersion: '0.2.0+49f190fe',
  platform: 'browser',
  exception: { type: 'TypeError', message: 'x is undefined', frames: ['f (http://10.0.0.7:5280/assets/index-AbC123xy.js:1:2)'] },
  log: 'opened C:\\Users\\Jane\\map.glb',
  ...o,
});

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

type Call = { url: string; init: RequestInit };
function relay(answers: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answers.shift() ?? { status: 503, body: {} };
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
  }) as unknown as typeof fetch;
  return { f, calls };
}

/** The reports sent (the relay is also asked once what it can do). */
const sent = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.filter((c) => !String(c[0]).endsWith('/hello')).length;

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sending a report', () => {
  it('sends it scrubbed, with the names loaded taken out', async () => {
    const { sendReport } = await import('./reports');
    const { noteNames } = await import('./trail');
    noteNames(['de_secretmap']);
    const { f, calls } = relay([{ status: 201, body: { ok: true, issue: 7 } }]);
    const out = await sendReport(report({ context: 'loading de_secretmap' }), null, f, 'https://relay.test');
    expect(out).toEqual({ done: true, issue: 7 });
    expect(calls[0].url).toBe('https://relay.test/report');
    expect((calls[0].init.headers as Record<string, string>)['x-heat3d-report']).toBe('1');
    const body = String(calls[0].init.body);
    expect(body).not.toMatch(/Jane|10\.0\.0\.7|secretmap/i);
    expect(body).toMatch(/<name>/);
  });

  it('sends a long log ahead as a report file and names it', async () => {
    const { sendReport } = await import('./reports');
    const { f, calls } = relay([{ status: 201, body: { ok: true, id: 'r-20261212-0123456789ab' } }, { status: 201, body: { ok: true, issue: 3 } }]);
    const log = Array.from({ length: 2000 }, (_, i) => `line ${i} C:\\Users\\Jane\\x`).join('\n');
    await sendReport(report(), log, f, 'https://relay.test');
    expect(calls[0].url).toBe('https://relay.test/report-file');
    expect(String(calls[0].init.body)).not.toMatch(/Jane/);
    expect(JSON.parse(String(calls[1].init.body)).reportFile).toBe('r-20261212-0123456789ab');
  });

  it('tries again later when the relay cannot take it, never when it refuses it', async () => {
    const { sendReport } = await import('./reports');
    expect(await sendReport(report(), null, relay([{ status: 503 }]).f, 'https://r')).toEqual({ done: false, retryMs: null });
    expect(await sendReport(report(), null, relay([{ status: 429, headers: { 'retry-after': '120' } }]).f, 'https://r')).toEqual({ done: false, retryMs: 120_000 });
    expect(await sendReport(report(), null, relay([{ status: 400 }]).f, 'https://r')).toEqual({ done: true, issue: 0 });
    const offline = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await sendReport(report(), null, offline, 'https://r')).toEqual({ done: false, retryMs: null });
  });
});

describe('kept reports', () => {
  it('are sent once, the same problem once a day, and not while sending is off', async () => {
    const mod = await import('./reports');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, issue: 9 }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    mod.useCrashReports.getState().setSend(false);
    await mod.keepReport(report());
    await mod.keepReport(report());
    await mod.keepReport(report({ kind: 'load' }));
    await mod.sendPending();
    expect(fetchMock).not.toHaveBeenCalled();
    mod.useCrashReports.setState({ send: true });
    await mod.sendPending();
    // Two problems: two sends; the repeat is marked, not sent.
    expect(sent(fetchMock)).toBe(2);
    const kept = await mod.listReports();
    expect(kept.map((r) => r.issue).sort()).toEqual([0, 9, 9]);
    await mod.sendPending();
    expect(sent(fetchMock)).toBe(2);
  });

  it('sending is on by default, and the choice is kept', async () => {
    const mod = await import('./reports');
    expect(mod.useCrashReports.getState().send).toBe(true);
    expect(mod.useCrashReports.getState().told).toBe(false);
    mod.useCrashReports.getState().setSend(false);
    vi.resetModules();
    const again = await import('./reports');
    expect(again.useCrashReports.getState().send).toBe(false);
    expect(again.useCrashReports.getState().told).toBe(true);
  });
});

describe('the page notices', () => {
  it('names a crash, a restarted page and a freeze at the next start; not errors or old ones', async () => {
    const { worthNotice, noticeKey } = await import('../ui/crash/CrashUI');
    const now = Date.now();
    const kept = (r: Partial<CrashReport>, o: { seen?: boolean; savedAt?: number } = {}) => ({ id: 'a', savedAt: o.savedAt ?? now, seen: o.seen ?? false, issue: null, attempts: 0, report: report(r) });
    expect(worthNotice(kept({ kind: 'crash', severity: 'fatal', exception: { type: 'unexpected-exit' } }), now)).toBe(true);
    expect(noticeKey(kept({ kind: 'crash', exception: { type: 'unexpected-exit' } }))).toBe('crash.notice.closed');
    expect(noticeKey(kept({ kind: 'crash', exception: { type: 'renderer-exited' } }))).toBe('crash.notice.restarted');
    expect(noticeKey(kept({ kind: 'freeze', exception: { type: 'window-thread-stuck' } }))).toBe('crash.notice.frozen');
    expect(worthNotice(kept({ kind: 'error' }), now)).toBe(false);
    expect(worthNotice(kept({ kind: 'crash' }, { seen: true }), now)).toBe(false);
    expect(worthNotice(kept({ kind: 'crash' }, { savedAt: now - 8 * 86_400_000 }), now)).toBe(false);
  });
});

// FB12-R stability: what the app writes itself (native errors) is sent while the app runs, not only at the next start.
describe('startAppSending', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('sends the unsent reports of the app every few minutes in the app, and does nothing in a browser', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ issue: 5 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { startAppSending, APP_SEND_EVERY_MS } = await import('./reports');
    expect(startAppSending()).toBeTypeOf('function');
    await vi.advanceTimersByTimeAsync(APP_SEND_EVERY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
    const kept = [{ id: 'r1-error', savedAt: 1, seen: false, issue: null as number | null, attempts: 0, report: report({ platform: 'app', kind: 'error', exception: { type: 'NativeError', message: 'chunk 3: no room' } }) }];
    const invoke = vi.fn(async (cmd: string, args?: { id?: string; issue?: number }) => {
      if (cmd === 'crash_list') return kept;
      if (cmd === 'crash_update' && args?.issue !== undefined && args.issue !== null) kept[0].issue = args.issue;
      return true;
    });
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke };
    const stop = startAppSending();
    await vi.advanceTimersByTimeAsync(APP_SEND_EVERY_MS + 10);
    expect(sent(fetchMock)).toBe(1);
    expect(kept[0].issue).toBe(5);
    stop();
  });
});
