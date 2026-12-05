/**
 * A line being drawn with the marks' Draw tool, for the others to watch it grow while the mouse is still down
 * (a long line drawn along a moving unit while the session plays takes seconds): a few frames a second over the
 * view relay (`clock` messages of their own key, `k: 'mdraw'`; passed on, never kept), as a dragged tactics
 * figure's (`boardLive.ts`). The line itself goes into the marks document once, when the mouse is let go; the
 * others keep showing the growing line until that line has arrived, so it never blinks out in between.
 */

import { create } from 'zustand';

type V3 = { x: number; y: number; z: number };

/** A frame at most this often, ms (the relay takes ten messages a second from a member, all kinds). */
const EVERY_MS = 200;
/** Points in one frame at most (a long line is thinned for the preview; the line itself keeps them all). */
const MAX_POINTS = 150;
/** A line whose frames stopped coming (its member left, a frame lost) is dropped after this long, ms. */
const STALE_MS = 4000;

export interface LiveLine {
  points: V3[];
  color: [number, number, number];
  /** The finished line's id, once let go: shown until the document has it. */
  done: string | null;
  at: number;
}

/** The lines the others are drawing now, by member id; `n` bumps on every change (the overlay redraws by it). */
export const useLiveLines = create<{ lines: ReadonlyMap<number, LiveLine>; n: number }>(() => ({ lines: new Map(), n: 0 }));

let mine: { points: V3[]; color: [number, number, number] } | null = null;
let ended: string | null | undefined;
let lastSent = -Infinity;
let lastLen = -1;

/** This viewer's line as it is drawn (null: let go, `id` the line it made, if any). */
export function drawingLine(points: V3[] | null, color: [number, number, number], id: string | null = null): void {
  if (points) {
    mine = { points, color };
    ended = undefined;
  } else if (mine) {
    mine = null;
    ended = id;
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100;

function thin(points: V3[]): V3[] {
  if (points.length <= MAX_POINTS) return points;
  const step = (points.length - 1) / (MAX_POINTS - 1);
  return Array.from({ length: MAX_POINTS }, (_, i) => points[Math.round(i * step)]);
}

/** Called ten times a second: the frame of a line being drawn, and its end. */
export function markLiveTick(now: number, send: (json: string) => void): void {
  if (mine) {
    // Unchanged (the mouse held still): again now and then, so the others do not take it for gone.
    if (now - lastSent < EVERY_MS || mine.points.length < 2 || (mine.points.length === lastLen && now - lastSent < STALE_MS / 3)) return;
    lastSent = now;
    lastLen = mine.points.length;
    const p = thin(mine.points).flatMap((q) => [r2(q.x), r2(q.y), r2(q.z)]);
    send(JSON.stringify({ k: 'mdraw', c: mine.color.map(r2), p }));
  } else if (ended !== undefined) {
    send(JSON.stringify({ k: 'mdraw', e: ended ?? '' }));
    ended = undefined;
    lastLen = -1;
  }
}

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e9;

function put(from: number, line: LiveLine | null): void {
  const lines = new Map(useLiveLines.getState().lines);
  if (line) lines.set(from, line);
  else lines.delete(from);
  useLiveLines.setState((s) => ({ lines, n: s.n + 1 }));
}

/** A view message from member `from` that is a line's frame: kept, and true; anything else: false. */
export function receiveMarkLive(from: number, json: string, now = performance.now()): boolean {
  if (!json.startsWith('{"k":"mdraw"')) return false;
  let m: { c?: unknown; p?: unknown; e?: unknown };
  try {
    m = JSON.parse(json) as typeof m;
  } catch {
    return true;
  }
  const cur = useLiveLines.getState().lines.get(from);
  if (typeof m.e === 'string') {
    // Let go: the line it made shows from the document; until then the preview stays (none made: gone now).
    if (cur && m.e && m.e.length <= 64) put(from, { ...cur, done: m.e, at: now });
    else put(from, null);
    return true;
  }
  const p = Array.isArray(m.p) ? m.p.slice(0, MAX_POINTS * 3) : [];
  const c = Array.isArray(m.c) && m.c.length === 3 && m.c.every(num) ? (m.c as [number, number, number]) : null;
  if (p.length < 6 || !p.every(num) || !c) return true;
  const points: V3[] = [];
  for (let i = 0; i + 2 < p.length; i += 3) points.push({ x: p[i] as number, y: p[i + 1] as number, z: p[i + 2] as number });
  put(from, { points, color: c, done: null, at: now });
  return true;
}

/** The others' lines to show now: those finished and in the document, or gone quiet, are dropped. */
export function liveLines(strokeIds: (id: string) => boolean, now = performance.now()): LiveLine[] {
  const { lines } = useLiveLines.getState();
  let drop: number[] | null = null;
  for (const [from, l] of lines) if ((l.done && strokeIds(l.done)) || now - l.at > STALE_MS) (drop ??= []).push(from);
  if (drop) {
    const next = new Map(lines);
    for (const f of drop) next.delete(f);
    useLiveLines.setState((s) => ({ lines: next, n: s.n + 1 }));
  }
  return [...useLiveLines.getState().lines.values()];
}

/** Everyone's lines dropped (the session ended). */
export function clearLiveLines(): void {
  if (useLiveLines.getState().lines.size) useLiveLines.setState((s) => ({ lines: new Map(), n: s.n + 1 }));
  mine = null;
  ended = undefined;
  lastLen = -1;
  lastSent = -Infinity;
}
