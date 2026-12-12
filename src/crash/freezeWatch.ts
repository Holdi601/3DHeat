/**
 * The browser's freeze watchdog (FB12-R stability; the app has its own, `crash.rs`): a worker (`freezeWorker.ts`) the
 * page sends a heartbeat every second. While the page is visible and no beat comes for `STALL_MS`, the worker keeps a
 * record that the page is stuck (`freezeRecords.ts`), so that:
 *
 * - a page that answers again reports the freeze (how long it was stuck) and offers a reload - the workspace comes
 *   back after it (`session/workspaceKeep.ts`);
 * - a page that ended while stuck (closed, reloaded, the browser's "Page unresponsive" > Exit) is reported by the next
 *   page, which says so in its notice.
 *
 * A hidden page's timers are slowed down by the browser, so only a visible page is watched; a gap in the worker's own
 * ticks (the computer slept) is never counted as the page's freeze.
 */

import { create } from 'zustand';
import { idbFreezeStore, type FreezeRecord, type FreezeStore } from './freezeRecords';

/** No beat for this long while visible: the page is stuck. */
export const STALL_MS = 15_000;
/** The page's beat and the worker's tick. */
export const BEAT_MS = 1_000;
/** A gap this long between the worker's own ticks: the computer slept or the worker was paused, not the page's fault. */
export const SLEEP_GAP_MS = 5_000;
/** How often a stuck page's record is renewed. */
export const RECORD_EVERY_MS = 2_000;
/** A record not renewed for this long belongs to a page that ended while stuck. */
export const DEAD_AFTER_MS = 8_000;

export interface WatchState {
  lastBeat: number;
  visible: boolean;
  lastTick: number;
  stuckSince: number | null;
  recordedAt: number;
}

export type WatchAction = { do: 'none' } | { do: 'record'; since: number } | { do: 'recovered'; ms: number };

export function watchState(now: number, visible = true): WatchState {
  return { lastBeat: now, visible, lastTick: now, stuckSince: null, recordedAt: 0 };
}

/** The worker's tick: a page silent for `STALL_MS` while visible is stuck (recorded, and renewed while it stays so). */
export function onTick(s: WatchState, now: number): WatchAction {
  if (now - s.lastTick > SLEEP_GAP_MS && s.stuckSince === null) s.lastBeat = now;
  s.lastTick = now;
  if (!s.visible) return { do: 'none' };
  if (s.stuckSince === null) {
    if (now - s.lastBeat < STALL_MS) return { do: 'none' };
    s.stuckSince = s.lastBeat;
    s.recordedAt = now;
    return { do: 'record', since: s.stuckSince };
  }
  if (now - s.recordedAt < RECORD_EVERY_MS) return { do: 'none' };
  s.recordedAt = now;
  return { do: 'record', since: s.stuckSince };
}

/** The page's beat: a stuck page answered again (how long it was stuck). */
export function onBeat(s: WatchState, now: number, visible: boolean): WatchAction {
  const was = s.stuckSince;
  s.lastBeat = now;
  s.visible = visible;
  s.stuckSince = null;
  return was === null ? { do: 'none' } : { do: 'recovered', ms: now - was };
}

/** Records of pages that ended while stuck (not renewed for `DEAD_AFTER_MS`), not this page's. */
export function deadRecords(all: FreezeRecord[], now: number, page: string): FreezeRecord[] {
  return all.filter((r) => r.page !== page && now - r.updated >= DEAD_AFTER_MS);
}

// ------------------------------------------------------------------ the page's side

/** The notice the crash host shows (`ui/crash/CrashUI.tsx`): the page was stuck for `seconds`; `ended`: it ended so. */
export const useFreezeNotice = create<{ shown: null | { seconds: number; ended: boolean } }>(() => ({ shown: null }));

export interface FreezeReporter {
  (kind: 'freeze', severity: 'error' | 'warning', context: string, error: { name: string; message: string }): unknown;
}

/** What the last pages left: reported once each, and removed; true when there was one (the notice says so). */
export async function reportDeadPages(store: FreezeStore, report: FreezeReporter, page: string, now = Date.now()): Promise<boolean> {
  const dead = deadRecords(await store.all().catch(() => []), now, page);
  for (const r of dead) {
    const s = Math.max(1, Math.round((r.updated - r.since) / 1000));
    await store.remove(r.page).catch(() => {});
    await report('freeze', 'error', 'the page stopped answering and ended while stuck (browser watchdog)', { name: 'PageUnresponsive', message: `no answer for at least ${s} s, then the page ended` });
  }
  if (dead.length) {
    const s = Math.max(...dead.map((r) => Math.round((r.updated - r.since) / 1000)));
    useFreezeNotice.setState({ shown: { seconds: s, ended: true } });
  }
  return dead.length > 0;
}

/** The page answered again after `ms`: reported, and the notice offers a reload. */
export function reportRecovered(report: FreezeReporter, ms: number): void {
  if (ms < STALL_MS) return;
  const s = Math.round(ms / 1000);
  void report('freeze', 'warning', 'the page did not answer for a while (browser watchdog)', { name: 'PageStalled', message: `no answer for ${s} s` });
  useFreezeNotice.setState({ shown: { seconds: s, ended: false } });
}

let started = false;

/**
 * Starts the watchdog once (the browser only: the app watches its page itself). `report` is the crash path's
 * `reportProblem`. Returns its stop.
 */
export function startFreezeWatch(report: FreezeReporter, store: FreezeStore = idbFreezeStore()): () => void {
  if (started || typeof window === 'undefined' || typeof Worker === 'undefined' || '__TAURI_INTERNALS__' in globalThis) return () => {};
  started = true;
  const page = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  void reportDeadPages(store, report, page);
  // A page closed stuck a moment ago still looks alive (its record is fresh): looked at again once it cannot.
  const again = window.setTimeout(() => void reportDeadPages(store, report, page), DEAD_AFTER_MS + 1000);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./freezeWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return () => {};
  }
  const beat = () => worker.postMessage({ beat: Date.now(), visible: document.visibilityState === 'visible' });
  worker.postMessage({ page, now: Date.now(), visible: document.visibilityState === 'visible' });
  worker.onmessage = (e: MessageEvent<{ recovered?: number }>) => {
    if (typeof e.data?.recovered === 'number') reportRecovered(report, e.data.recovered);
  };
  const timer = window.setInterval(beat, BEAT_MS);
  document.addEventListener('visibilitychange', beat);
  // Closed normally: no record is left behind (the worker ends with the page).
  return () => {
    window.clearInterval(timer);
    window.clearTimeout(again);
    document.removeEventListener('visibilitychange', beat);
    worker.terminate();
    started = false;
  };
}
