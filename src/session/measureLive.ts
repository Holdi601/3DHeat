/**
 * A ruler someone holds up, for everyone to see (user test 2026-12-12: when others measured, no line and no
 * length showed). The ruler of the Measure panel and the tactics board's ruler are this viewer's own tools; while
 * one is out, its points (and the point under the mouse while it is laid) go over the view relay a few times a
 * second (`clock` messages of their own key, `k: 'meas'`; passed on, never kept, a viewer's too, as its pointer
 * is), and the others draw the line with its length (`RulerOverlay` in `SessionLayer.tsx`). Put away, one last
 * frame says so; a ruler whose frames stop coming (its member left, a frame lost) is dropped after a while.
 *
 * Compact: points rounded to centimetres, at most `MAX_POINTS`, and a ruler that did not change is said again
 * only every `KEEP_MS` (so the others do not take it for gone), not ten times a second.
 */

import { create } from 'zustand';

type V3 = { x: number; y: number; z: number };

/** A frame at most this often while the ruler changes, ms. */
export const EVERY_MS = 200;
/** An unchanged ruler said again this often, ms (well inside `STALE_MS`). */
export const KEEP_MS = 1300;
/** A ruler whose frames stopped coming is dropped after this long, ms. */
export const STALE_MS = 4000;
/** Points in one frame at most. */
export const MAX_POINTS = 64;

/** A ruler: its points in the world and its world units per metre (the length is read from it on each screen). */
export interface Ruler {
  points: V3[];
  /** World units per metre (1 for the Measure panel's ruler; the board's from its plan). */
  u: number;
}

export interface LiveRuler extends Ruler {
  at: number;
}

/** The rulers the others hold up now, by member id; `n` bumps on every change (the overlay redraws by it). */
export const useLiveRulers = create<{ rulers: ReadonlyMap<number, LiveRuler>; n: number }>(() => ({ rulers: new Map(), n: 0 }));

let lastJson = '';
let lastSent = -Infinity;
let out = false;

const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e9;

/** The frame a ruler travels as. */
export function rulerJson(r: Ruler): string {
  const pts = r.points.length > MAX_POINTS ? [...r.points.slice(0, MAX_POINTS - 1), r.points[r.points.length - 1]] : r.points;
  return JSON.stringify({ k: 'meas', u: Math.round(r.u * 1e4) / 1e4, p: pts.flatMap((q) => [r2(q.x), r2(q.y), r2(q.z)]) });
}

/** Called ten times a second with this viewer's ruler (null: none out): a frame when it changed, now and then when not, and once when put away. */
export function measureLiveTick(now: number, mine: Ruler | null, send: (json: string) => void): void {
  if (mine && mine.points.length >= 2 && num(mine.u) && mine.u > 0) {
    const json = rulerJson(mine);
    const changed = json !== lastJson;
    if (now - lastSent < (changed ? EVERY_MS : KEEP_MS)) return;
    lastJson = json;
    lastSent = now;
    out = true;
    send(json);
  } else if (out) {
    out = false;
    lastJson = '';
    lastSent = -Infinity;
    send(JSON.stringify({ k: 'meas', e: 1 }));
  }
}

function put(from: number, r: LiveRuler | null): void {
  const rulers = new Map(useLiveRulers.getState().rulers);
  if (r) rulers.set(from, r);
  else if (!rulers.delete(from)) return;
  useLiveRulers.setState((s) => ({ rulers, n: s.n + 1 }));
}

/** A view message from member `from` that is a ruler's frame: kept, and true; anything else: false. */
export function receiveMeasureLive(from: number, json: string, now = performance.now()): boolean {
  if (!json.startsWith('{"k":"meas"')) return false;
  let m: { u?: unknown; p?: unknown; e?: unknown };
  try {
    m = JSON.parse(json) as typeof m;
  } catch {
    return true;
  }
  if (m.e !== undefined) {
    put(from, null);
    return true;
  }
  const p = Array.isArray(m.p) ? m.p.slice(0, MAX_POINTS * 3) : [];
  const u = num(m.u) && m.u > 0 ? m.u : 1;
  if (p.length < 6 || !p.every(num)) return true;
  const points: V3[] = [];
  for (let i = 0; i + 2 < p.length; i += 3) points.push({ x: p[i] as number, y: p[i + 1] as number, z: p[i + 2] as number });
  put(from, { points, u, at: now });
  return true;
}

/** The others' rulers to show now (those gone quiet dropped), with whose they are. */
export function liveRulers(now = performance.now()): [number, LiveRuler][] {
  const { rulers } = useLiveRulers.getState();
  for (const [from, r] of rulers) if (now - r.at > STALE_MS) put(from, null);
  return [...useLiveRulers.getState().rulers];
}

/** A ruler's length in metres. */
export function rulerMetres(r: Ruler): number {
  let n = 0;
  for (let i = 1; i < r.points.length; i++) n += Math.hypot(r.points[i].x - r.points[i - 1].x, r.points[i].y - r.points[i - 1].y, r.points[i].z - r.points[i - 1].z);
  return n / (r.u > 0 ? r.u : 1);
}

/** Someone left: their ruler goes. */
export function rulerGone(from: number): void {
  put(from, null);
}

/** Everyone's rulers dropped (the session ended), and this viewer's said again from scratch. */
export function clearLiveRulers(): void {
  if (useLiveRulers.getState().rulers.size) useLiveRulers.setState((s) => ({ rulers: new Map(), n: s.n + 1 }));
  lastJson = '';
  lastSent = -Infinity;
  out = false;
}
