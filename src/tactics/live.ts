/**
 * Figures another member of a session is dragging on the tactics board right now. While a drag lasts, its
 * figures' places travel apart from the board's document (`session/boardLive.ts`, a few a second; the document
 * gets the place they are let go at, once); here they are shown where they are going, eased between those
 * frames and carried on a moment along their way, so the figure glides instead of hopping. After the drag a
 * figure stays where it was let go until the document has it there too (no step back and forth).
 */

import type { BoardPose } from './plan';

type V3 = { x: number; y: number; z: number };

/** How far ahead a dragged figure is carried on along its last motion, ms. */
const PREDICT_MS = 100;
/** How fast what is shown closes on it, ms (time constant). */
const TAU_MS = 80;
/** Frames come at most this often; ones that came closer were held up on the way, ms. */
const SEND_MS = 180;
/** A let-go figure the document has not caught up with after this long is given back to the document, ms. */
const HOLD_MS = 3000;

interface Live {
  step: number;
  last: V3;
  lastAt: number;
  prev: V3 | null;
  prevAt: number;
  yaw: number;
  pos: V3;
  t: number;
  /** When it was let go (0 while dragged). */
  ended: number;
}

const live = new Map<string, Live>();

/** A frame of a drag: figure id -> where it is now, in `step`. */
export function noteLive(step: number, items: { id: string; x: number; y: number; z: number; yaw: number }[], now = performance.now()): void {
  for (const it of items) {
    const p = { x: it.x, y: it.y, z: it.z };
    const s = live.get(it.id);
    if (!s || s.step !== step) {
      live.set(it.id, { step, last: p, lastAt: now, prev: null, prevAt: 0, yaw: it.yaw, pos: { ...p }, t: now, ended: 0 });
      continue;
    }
    s.prev = s.last;
    s.prevAt = s.lastAt;
    s.last = p;
    s.lastAt = now;
    s.yaw = it.yaw;
    s.ended = 0;
  }
}

/** The drag of these figures (all of them when none are named) ended. */
export function endLive(ids: string[] | null, now = performance.now()): void {
  for (const [id, s] of live) if (!ids || ids.includes(id)) s.ended = now;
}

/** Whether a figure is shown from a drag now (the board is drawn every frame meanwhile). */
export function liveBoardActive(): boolean {
  return live.size > 0;
}

function shown(s: Live, now: number): V3 {
  const dt = Math.min(250, Math.max(0, now - s.t));
  s.t = now;
  let target = s.last;
  if (s.prev && !s.ended) {
    const gap = Math.max(SEND_MS, s.lastAt - s.prevAt);
    if (gap < 1000) {
      const k = Math.min(PREDICT_MS, Math.max(0, now - s.lastAt)) / gap;
      target = { x: s.last.x + (s.last.x - s.prev.x) * k, y: s.last.y + (s.last.y - s.prev.y) * k, z: s.last.z + (s.last.z - s.prev.z) * k };
    }
  }
  const k = 1 - Math.exp(-dt / TAU_MS);
  s.pos = { x: s.pos.x + (target.x - s.pos.x) * k, y: s.pos.y + (target.y - s.pos.y) * k, z: s.pos.z + (target.z - s.pos.z) * k };
  return s.pos;
}

/**
 * The board's poses at `step` with the figures being dragged elsewhere put where they are shown. A let-go
 * figure is handed back to the document once the document has it where it was let go (or after a while).
 */
export function applyLive(poses: Map<string, BoardPose>, step: number, now = performance.now()): void {
  for (const [id, s] of live) {
    const p = poses.get(id);
    // Frames that stopped coming (the member left mid-drag): let go where it was last.
    if (!s.ended && now - s.lastAt > 2000) s.ended = now;
    if (s.ended) {
      const there = p && Math.hypot(p.x - s.last.x, p.z - s.last.z) < 0.05;
      const settled = Math.hypot(s.pos.x - s.last.x, s.pos.y - s.last.y, s.pos.z - s.last.z) < 0.01;
      if ((there && settled) || now - s.ended > HOLD_MS || !p) {
        live.delete(id);
        continue;
      }
    }
    if (!p || s.step !== step) continue;
    const q = shown(s, now);
    poses.set(id, { ...p, x: q.x, y: q.y, z: q.z, yaw: s.yaw });
  }
}

/** Forgets every drag (the session ended). */
export function clearLive(): void {
  live.clear();
}
