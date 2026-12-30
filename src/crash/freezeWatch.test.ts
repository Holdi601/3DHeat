import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEAD_AFTER_MS, RECORD_EVERY_MS, SLEEP_GAP_MS, STALL_MS, deadRecords, onBeat, onTick, reportDeadPages, HOLDERS_AFTER_MS, noteLongFrame, reportRecovered, useFreezeNotice, watchState } from './freezeWatch';
import type { FreezeRecord, FreezeStore } from './freezeRecords';

/** Ticks the worker every second from `from` to `to` (inclusive), the page silent; the actions taken. */
function silent(s: ReturnType<typeof watchState>, from: number, to: number) {
  const out = [];
  for (let t = from; t <= to; t += 1000) out.push(onTick(s, t));
  return out.filter((a) => a.do !== 'none');
}

beforeEach(() => useFreezeNotice.setState({ shown: null }));

describe('browser freeze watchdog', () => {
  it('a page beating every second is never stuck', () => {
    const s = watchState(0);
    for (let t = 1000; t < 120_000; t += 1000) {
      expect(onBeat(s, t, true).do).toBe('none');
      expect(onTick(s, t + 500).do).toBe('none');
    }
  });

  it('a visible page silent for STALL_MS is recorded, renewed while stuck, and reported once it answers', () => {
    const s = watchState(0);
    const acts = silent(s, 1000, STALL_MS + 6000);
    expect(acts[0]).toEqual({ do: 'record', since: 0 });
    // Renewed every RECORD_EVERY_MS while stuck: the next page can tell a live stall from a dead one.
    expect(acts.length).toBe(1 + Math.floor(6000 / RECORD_EVERY_MS));
    expect(onBeat(s, STALL_MS + 7000, true)).toEqual({ do: 'recovered', ms: STALL_MS + 7000 });
    expect(onTick(s, STALL_MS + 8000).do).toBe('none');
  });

  it('a hidden page (timers slowed by the browser) is not watched', () => {
    const s = watchState(0, false);
    expect(silent(s, 1000, 120_000)).toEqual([]);
    // Visible again: its beat comes at once, nothing is reported.
    expect(onBeat(s, 121_000, true).do).toBe('none');
  });

  it('the computer sleeping (a gap in the worker\'s own ticks) is not the page\'s freeze', () => {
    const s = watchState(0);
    onTick(s, 1000);
    // Two minutes later the worker ticks again, before the page's first beat after waking.
    expect(onTick(s, 1000 + SLEEP_GAP_MS + 120_000).do).toBe('none');
    expect(onTick(s, 2000 + SLEEP_GAP_MS + 120_000).do).toBe('none');
  });

  it('records of pages that ended while stuck are those not renewed; never this page\'s', () => {
    const now = 1_000_000;
    const all: FreezeRecord[] = [
      { page: 'dead', since: now - 60_000, updated: now - DEAD_AFTER_MS - 1 },
      { page: 'live', since: now - 30_000, updated: now - 500 },
      { page: 'me', since: 0, updated: 0 },
    ];
    expect(deadRecords(all, now, 'me').map((r) => r.page)).toEqual(['dead']);
  });

  it('reports a page that ended stuck once, removes its record, and the notice says so', async () => {
    const now = 1_000_000;
    let recs: FreezeRecord[] = [{ page: 'old', since: now - 70_000, updated: now - 40_000 }];
    const store: FreezeStore = { put: async () => {}, remove: async (p) => void (recs = recs.filter((r) => r.page !== p)), all: async () => recs };
    const reports: Array<{ severity: string; message: string; context: string }> = [];
    const report = (_k: 'freeze', severity: 'error' | 'warning', context: string, e: { name: string; message: string }) => void reports.push({ severity, context, message: e.message });
    expect(await reportDeadPages(store, report, 'me', now)).toBe(true);
    expect(recs).toEqual([]);
    expect(reports).toEqual([{ severity: 'error', context: expect.stringContaining('ended while stuck'), message: 'no answer for at least 30 s, then the page ended' }]);
    expect(useFreezeNotice.getState().shown).toEqual({ seconds: 30, ended: true });
    // Technical only: no names, paths or data in what is reported.
    expect(JSON.stringify(reports)).not.toMatch(/[\\/]|https?:/);
    expect(await reportDeadPages(store, report, 'me', now)).toBe(false);
    expect(reports.length).toBe(1);
  });

  it('a page that answered again is reported as a warning with a reload offered; short hiccups are not', () => {
    vi.useFakeTimers();
    const reports: string[] = [];
    const report = (_k: 'freeze', severity: 'error' | 'warning', _c: string, e: { name: string; message: string }) => void reports.push(`${severity} ${e.name} ${e.message}`);
    reportRecovered(report, 3000);
    expect(reports).toEqual([]);
    expect(useFreezeNotice.getState().shown).toBeNull();
    reportRecovered(report, 21_400);
    vi.advanceTimersByTime(HOLDERS_AFTER_MS);
    vi.useRealTimers();
    expect(reports).toEqual(['warning PageStalled no answer for 21 s']);
    expect(useFreezeNotice.getState().shown).toEqual({ seconds: 21, ended: false });
  });

  // 2026-12-30: thirteen freeze reports said only "no answer for 20 s".
  it('says which functions held the page', () => {
    vi.useFakeTimers();
    const made: Array<{ message: string; frames?: string[] }> = [];
    noteLongFrame({ startTime: 0, duration: 300, scripts: [{ duration: 300, sourceFunctionName: 'short' }] });
    noteLongFrame({ startTime: 10, duration: 20_000, scripts: [{ duration: 1500, sourceFunctionName: 'b', sourceURL: 'http://x/a.js', invoker: 'Worker.onmessage' }, { duration: 18_000, sourceFunctionName: 'build', sourceURL: 'http://x/a.js', invoker: 'FrameRequestCallback' }, { duration: 20, sourceFunctionName: 'tiny' }] });
    noteLongFrame({ startTime: 21_000, duration: 1200, scripts: [{ duration: 1200, sourceFunctionName: 'later' }] });
    reportRecovered((_k, _s, _c, e) => void made.push(e), 20_000);
    vi.advanceTimersByTime(HOLDERS_AFTER_MS);
    expect(made).toEqual([{ name: 'PageStalled', message: 'no answer for 20 s; 18.0 s in build by FrameRequestCallback; 1.5 s in b by Worker.onmessage', frames: ['build (http://x/a.js)', 'b (http://x/a.js)'] }]);
    // Said once: the next freeze is not blamed on it.
    reportRecovered((_k, _s, _c, e) => void made.push(e), 16_000);
    vi.advanceTimersByTime(HOLDERS_AFTER_MS);
    vi.useRealTimers();
    expect(made[1].message).toBe('no answer for 16 s');
  });
});
