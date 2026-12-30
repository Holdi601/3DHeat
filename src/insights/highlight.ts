/**
 * The finding picked, shown in the 3D view: the outline of its fitted place
 * (a ring at its floor and its ceiling, joined at four corners, and a mast),
 * a pulse that runs out from its centre a few times when it is picked so the
 * eye finds it, and a small cross at each event it is about. Drawn as the
 * engine's top lines, seven floats a vertex, merged with the other places'
 * lines (`withInsightLines`): rebuilt on a pick and for each step of the
 * pulse, never per frame otherwise.
 */

import { create } from 'zustand';
import type { Dataset } from '../state/types';
import type { FittedPlace } from './fit';
import { noteLeftOut } from '../data/notDrawn';

type Lines = { data: Float32Array; count: number } | null;

/**
 * A finding's place as a session shares it with the others (`session/viewSlices.ts`): its outline and
 * the points it marks, rounded to the metre, without the rows (a member draws the same from it).
 */
export interface SharedPlace {
  x: number;
  z: number;
  radius: number;
  floor: number;
  ceil: number;
  hull?: [number, number][];
  points: [number, number, number][];
  /** Events of the place past those points. */
  more?: number;
  noOutline?: boolean;
}

interface HighlightState {
  lines: Lines;
  /** The insight shown, null for none. */
  id: string | null;
  /** Its place, for the others in a session; null for none. */
  place: SharedPlace | null;
  set: (p: Partial<HighlightState>) => void;
}

export const useInsightHighlight = create<HighlightState>((set) => ({ lines: null, id: null, place: null, set: (p) => set(p) }));

const RING: [number, number, number] = [0.3, 0.95, 1];
const EVENT: [number, number, number] = [1, 0.85, 0.3];
const SEGS = 64;
/** Events marked at most: the crosses are built again for each step of the pulse. Past it, evenly out of all (`marksLeftOut`, said over the view). */
export const MAX_MARKS = 1500;

/** At most `MAX_MARKS` of `n` things: which, evenly out of all. */
function* evenly(n: number): Generator<number> {
  const most = Math.min(n, MAX_MARKS);
  for (let k = 0; k < most; k++) yield Math.floor((k * n) / most);
}

/** How many of a place's events have no cross of their own. */
export function marksLeftOut(f: FittedPlace): number {
  return (f.more ?? 0) + Math.max(0, (f.points ? f.points.length : Math.max(f.count, f.rows.length)) - Math.min(MAX_MARKS, f.points ? f.points.length : f.rows.length));
}

/** The highlight's lines: `pulse` 0..1 is how far the running ring has got, null for none. */
export function highlightLines(f: FittedPlace, ds: Dataset | null, pulse: number | null): { data: Float32Array; count: number } {
  const out: number[] = [];
  const seg = (a: number[], b: number[], c: [number, number, number], alpha: number) => out.push(a[0], a[1], a[2], ...c, alpha, b[0], b[1], b[2], ...c, alpha);
  const ring = (y: number, r: number, c: [number, number, number], alpha: number) => {
    for (let k = 0; k < SEGS; k++) {
      const a0 = (k / SEGS) * Math.PI * 2;
      const a1 = ((k + 1) / SEGS) * Math.PI * 2;
      seg([f.x + Math.cos(a0) * r, y, f.z + Math.sin(a0) * r], [f.x + Math.cos(a1) * r, y, f.z + Math.sin(a1) * r], c, alpha);
    }
  };
  // The outline: the hull of the events where there is one, else a ring; at the floor and the ceiling.
  const shape = (y: number, scale: number, c: [number, number, number], alpha: number) => {
    const h = f.hull;
    if (!h || h.length < 3) return ring(y, f.radius * scale, c, alpha);
    for (let k = 0; k < h.length; k++) {
      const p = h[k];
      const q = h[(k + 1) % h.length];
      seg([f.x + (p[0] - f.x) * scale, y, f.z + (p[1] - f.z) * scale], [f.x + (q[0] - f.x) * scale, y, f.z + (q[1] - f.z) * scale], c, alpha);
    }
  };
  if (!f.noOutline) {
    shape(f.floor, 1, RING, 0.95);
    shape(f.ceil, 1, RING, 0.6);
    const posts: [number, number][] = f.hull && f.hull.length >= 3 ? f.hull.filter((_, k, h) => k % Math.max(1, Math.floor(h.length / 4)) === 0).slice(0, 6) : [0, 1, 2, 3].map((k) => {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      return [f.x + Math.cos(a) * f.radius, f.z + Math.sin(a) * f.radius];
    });
    for (const [x, z] of posts) seg([x, f.floor, z], [x, f.ceil, z], RING, 0.5);
    const mast = Math.max(f.ceil - f.floor, f.radius * 0.5);
    seg([f.x, f.floor, f.z], [f.x, f.ceil + mast * 0.5, f.z], RING, 0.9);
    if (pulse !== null) {
      // Out from the centre and fading, at mid height.
      const y = (f.floor + f.ceil) / 2;
      shape(y, 0.15 + 1.1 * pulse, RING, 0.95 * (1 - pulse));
    }
  }
  const s = Math.max(f.radius * 0.03, 0.15);
  const cross = (x: number, y: number, z: number) => {
    seg([x - s, y, z], [x + s, y, z], EVENT, 0.85);
    seg([x, y, z - s], [x, y, z + s], EVENT, 0.85);
    seg([x, y - s, z], [x, y + s, z], EVENT, 0.85);
  };
  if (f.points) for (const k of evenly(f.points.length)) cross(...f.points[k]);
  else if (ds)
    for (const k of evenly(f.rows.length)) {
      const i = f.rows[k];
      cross(ds.px[i], ds.py[i], ds.pz[i]);
    }
  return { data: Float32Array.from(out), count: out.length / 7 };
}

const r1 = (v: number) => Math.round(v);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** The place as it is shared: the events it marks as points (as many as are drawn), rounded to the metre. */
export function sharedPlace(f: FittedPlace, ds: Dataset | null): SharedPlace {
  const points: [number, number, number][] = [];
  if (f.points) for (const k of evenly(f.points.length)) points.push([r1(f.points[k][0]), r1(f.points[k][1]), r1(f.points[k][2])]);
  else if (ds)
    for (const k of evenly(f.rows.length)) {
      const i = f.rows[k];
      points.push([r1(ds.px[i]), r1(ds.py[i]), r1(ds.pz[i])]);
    }
  const more = f.points || ds ? marksLeftOut(f) : 0;
  return {
    x: r2(f.x),
    z: r2(f.z),
    radius: r2(f.radius),
    floor: r2(f.floor),
    ceil: r2(f.ceil),
    ...(f.hull ? { hull: f.hull.slice(0, 256).map(([x, z]) => [r2(x), r2(z)] as [number, number]) } : {}),
    points,
    ...(more ? { more } : {}),
    ...(f.noOutline ? { noOutline: true } : {}),
  };
}

/** A shared place back as one to draw: its points marked, no rows. */
export function placeOf(p: SharedPlace): FittedPlace {
  return { x: p.x, z: p.z, radius: p.radius, floor: p.floor, ceil: p.ceil, rows: new Int32Array(0), count: p.points.length, fitted: true, hull: p.hull, points: p.points, more: Number.isFinite(p.more) ? Math.max(0, p.more!) : 0, noOutline: p.noOutline };
}

let timer = 0;

/**
 * Show a fitted place: outlined, its events marked, and the pulse run
 * `pulses` times over `seconds`. `redraw` asks the engine for a frame.
 */
export function showHighlight(id: string, f: FittedPlace, ds: Dataset | null, redraw: () => void, pulses = 3, seconds = 2.4): void {
  window.clearInterval(timer);
  const t0 = performance.now();
  const st = useInsightHighlight.getState();
  st.set({ id, lines: highlightLines(f, ds, 0), place: sharedPlace(f, ds) });
  noteLeftOut('insightMarks', ds || f.points ? marksLeftOut(f) : 0);
  redraw();
  timer = window.setInterval(() => {
    const u = (performance.now() - t0) / 1000 / seconds;
    if (useInsightHighlight.getState().id !== id) {
      window.clearInterval(timer);
      return;
    }
    if (u >= 1) {
      window.clearInterval(timer);
      useInsightHighlight.getState().set({ lines: highlightLines(f, ds, null) });
    } else useInsightHighlight.getState().set({ lines: highlightLines(f, ds, (u * pulses) % 1) });
    redraw();
  }, 50);
}

export function clearHighlight(redraw?: () => void): void {
  window.clearInterval(timer);
  useInsightHighlight.getState().set({ id: null, lines: null, place: null });
  noteLeftOut('insightMarks', 0);
  redraw?.();
}

let merged: { base: unknown; lines: unknown; out: { data: Float32Array; count: number } } | null = null;

/** The engine's top lines with the highlight's after them (the same arrays again while neither changes). */
export function withInsightLines(base: Lines): Lines {
  const lines = useInsightHighlight.getState().lines;
  if (!lines) return base;
  if (!base) return lines;
  if (merged && merged.base === base && merged.lines === lines) return merged.out;
  const data = new Float32Array((base.count + lines.count) * 7);
  data.set(base.data.subarray(0, base.count * 7));
  data.set(lines.data.subarray(0, lines.count * 7), base.count * 7);
  merged = { base, lines, out: { data, count: base.count + lines.count } };
  return merged.out;
}
