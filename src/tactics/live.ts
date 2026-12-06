/**
 * Figures another member of a session is dragging on the tactics board right now. While a drag lasts, its
 * figures' places travel apart from the board's document (`session/boardLive.ts`, a few a second; the document
 * gets the place they are let go at, once); here they are shown where they are going, eased between those
 * frames and carried on a moment along their way, so the figure glides instead of hopping. After the drag a
 * figure stays where it was let go until the document has it there too (no step back and forth).
 */

import type { BoardPose } from './plan';

type V3 = { x: number; y: number; z: number };

/** Shown this far in the past, ms: nearly now, between two frames when both are here. */
const LAG_MS = 40;
/**
 * Carried on past the newest frame along its motion for at most this long, ms: frames say when they were
 * taken, so frames held up on the way (a lost packet sent again) leave the figure moving at the pace it had.
 * A figure held still mid-drag still gets its frames (`session/boardLive.ts`), so it stops a frame later.
 */
const AHEAD_MS = 700;
/** Frames further apart than this are not one motion (the drag paused): no carrying on between them, ms. */
const STILL_MS = 1000;
/** How fast what is shown closes on it, ms (time constant). */
const TAU_MS = 60;
/** Frames kept a figure, for showing it between two of them. */
const KEEP = 8;
/** A let-go figure the document has not caught up with after this long is given back to the document, ms. */
const HOLD_MS = 3000;

interface Frame {
  /** When it was taken: by the server's clock when the frame says so (`timed`), else when it came. */
  t: number;
  p: V3;
}

interface Live {
  step: number;
  frames: Frame[];
  /** Its frames' times are the server's clock's (shown by the server's now), not when they came. */
  timed: boolean;
  last: V3;
  /** When the newest frame came. */
  lastAt: number;
  yaw: number;
  pos: V3;
  t: number;
  /** When it was let go (0 while dragged). */
  ended: number;
}

const live = new Map<string, Live>();

/** The server's clock now, ms (the session's; set when one is joined). */
let serverNow: (() => number) | null = null;

/** The session's server clock, for frames that say when they were taken (none: frames are shown as they came). */
export function setLiveClock(fn: (() => number) | null): void {
  serverNow = fn;
}

/**
 * A frame of a drag: figure id -> where it is now, in `step`. `sent` is when the dragging member took it, by
 * the server's clock (`setLiveClock`); without it (or a clock) the frame is timed by when it came.
 */
export function noteLive(
  step: number,
  items: { id: string; x: number; y: number; z: number; yaw: number }[],
  now = performance.now(),
  sent?: number,
): void {
  const timed = sent !== undefined && serverNow !== null;
  const t = timed ? sent : now;
  for (const it of items) {
    const p = { x: it.x, y: it.y, z: it.z };
    const s = live.get(it.id);
    if (!s || s.step !== step || s.timed !== timed) {
      live.set(it.id, { step, frames: [{ t, p }], timed, last: p, lastAt: now, yaw: it.yaw, pos: { ...p }, t: now, ended: 0 });
      continue;
    }
    // One taken before the newest came late (overtaken on the way): its place in the motion is past.
    const newest = s.frames[s.frames.length - 1];
    if (newest && t <= newest.t) continue;
    s.frames.push({ t, p });
    if (s.frames.length > KEEP) s.frames.shift();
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

const lerp = (a: V3, b: V3, u: number): V3 => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u });

/** Where the frames put a figure at `at`: between the two around it, else carried on along the newest two. */
function framesAt(f: Frame[], at: number): V3 {
  const b = f[f.length - 1];
  if (at >= b.t) {
    // The motion from the newest frame and one at least a tenth of a second before it.
    let j = f.length - 2;
    while (j > 0 && b.t - f[j].t < 100) j--;
    const a = f[j];
    if (!a || b.t - a.t < 100 || b.t - a.t > STILL_MS) return b.p;
    return lerp(b.p, { x: 2 * b.p.x - a.p.x, y: 2 * b.p.y - a.p.y, z: 2 * b.p.z - a.p.z }, Math.min(AHEAD_MS, at - b.t) / (b.t - a.t));
  }
  if (at <= f[0].t) return f[0].p;
  let i = f.length - 1;
  while (i > 0 && f[i - 1].t > at) i--;
  const a = f[i - 1];
  const c = f[i];
  // After a still moment (no frames while the figure was held still), the move starts a frame before the next.
  const from = c.t - a.t > 250 ? c.t - 200 : a.t;
  return lerp(a.p, c.p, c.t > from ? Math.max(0, (at - from) / (c.t - from)) : 1);
}

function shown(s: Live, now: number): V3 {
  const dt = Math.min(250, Math.max(0, now - s.t));
  s.t = now;
  const target = s.ended ? s.last : framesAt(s.frames, (s.timed && serverNow ? serverNow() : now) - LAG_MS);
  const k = 1 - Math.exp(-dt / TAU_MS);
  s.pos = lerp(s.pos, target, k);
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
