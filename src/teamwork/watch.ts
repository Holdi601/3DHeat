/**
 * Who looked where: a fan of rays from everybody's eyes, 30 degrees to each side of the view, four times a second,
 * as far as the walls and shut doors let it. From it which squares of a room's floor the team looked at and when,
 * which ways into a room nobody watched, and who held a doorway. Pure.
 */

import { CELL, centre, roomAt, type FloorPlan } from './floor';
import { eyeAt, flat, isDown, posAt, viewAt, wrap, yawTo } from './kit';
import type { Sight } from './sight';
import type { Door, Track, V3, Watch } from './types';

export const TICK = 0.25;
/** Half the fan, and between two of its rays, radians. */
export const FAN_HALF = Math.PI / 6;
export const RAYS = 13;
const BETWEEN = (2 * FAN_HALF) / (RAYS - 1);
/** As far as is looked at, m. */
export const FAR = 20;
export const NEVER = 65535;
/** Looking at the floor or the sky is looking at no angle, radians. */
const STEEP = (50 * Math.PI) / 180;

/** The free distances of a fan, into `out` from `o`, 0.1 m each. */
export function fanOf(sight: Sight, eye: V3, yaw: number, t: number, round: number, out: Uint8Array, o: number, far = FAR): void {
  for (let i = 0; i < RAYS; i++) {
    const a = yaw - FAN_HALF + i * BETWEEN;
    out[o + i] = Math.min(255, Math.floor(sight.level(eye, Math.sin(a), -Math.cos(a), far, t, round) * 10));
  }
}

/** Whether a fan reaches a point `x, z` away from its eyes. */
export function inFan(free: Uint8Array, o: number, yaw: number, x: number, z: number, slack = 0.15): boolean {
  const d = Math.hypot(x, z);
  if (d < 0.4) return true;
  const off = wrap(Math.atan2(x, -z) - yaw) + FAN_HALF;
  if (off < 0 || off > 2 * FAN_HALF) return false;
  // Between two rays that end on different walls the nearer one decides for its half.
  const f = off / BETWEEN;
  const i = Math.min(RAYS - 2, Math.floor(f));
  const [a, b] = [free[o + i] / 10, free[o + i + 1] / 10];
  return d <= (Math.abs(a - b) < 1 ? a + (b - a) * (f - i) : f - i < 0.5 ? a : b) + slack;
}

/** Every square of floor a fan covers. */
export function eachSeen(p: FloorPlan, eye: ArrayLike<number>, e: number, yaw: number, free: Uint8Array, o: number, tell: (node: number) => void): void {
  let far = 0;
  for (let i = 0; i < RAYS; i++) far = Math.max(far, free[o + i] / 10);
  far += 0.2;
  // The box round the fan, not round the whole circle.
  let [x0, x1, z0, z1] = [0, 0, 0, 0];
  for (let i = 0; i < RAYS; i++) {
    const a = yaw - FAN_HALF + i * BETWEEN;
    const r = free[o + i] / 10 + 0.3;
    const [x, z] = [Math.sin(a) * r, -Math.cos(a) * r];
    [x0, x1, z0, z1] = [Math.min(x0, x), Math.max(x1, x), Math.min(z0, z), Math.max(z1, z)];
  }
  const [ex, ey, ez] = [eye[e], eye[e + 1], eye[e + 2]];
  const [i0, i1] = [Math.max(0, Math.floor((ex + x0) / CELL) - p.x0), Math.min(p.w - 1, Math.floor((ex + x1) / CELL) - p.x0)];
  const [j0, j1] = [Math.max(0, Math.floor((ez + z0) / CELL) - p.z0), Math.min(p.h - 1, Math.floor((ez + z1) / CELL) - p.z0)];
  for (let j = j0; j <= j1; j++) {
    const z = (j + p.z0 + 0.5) * CELL - ez;
    for (let i = i0; i <= i1; i++) {
      let n = p.first[j * p.w + i];
      if (n < 0) continue;
      const x = (i + p.x0 + 0.5) * CELL - ex;
      if (x * x + z * z > far * far || !inFan(free, o, yaw, x, z)) continue;
      // The storey one is on, no other.
      for (; n >= 0; n = p.next[n]) if (p.y[n] < ey && p.y[n] > ey - 2.2) tell(n);
    }
  }
}

/** Near enough to a room for its view to matter: in it, or by a way in. */
const BESIDE = 8;

/** Everybody's fans in one round, and what each side of `sides` had looked at by when. */
export function watchOf(sight: Sight, plan: FloorPlan, doors: readonly Door[], round: number, t0: number, t1: number, tracks: readonly Track[], sideOf: (person: number) => number, sides: readonly number[], feet: number): Watch {
  const mine = tracks.filter((tr) => sides.includes(sideOf(tr.person)));
  const ticks = Math.max(1, Math.floor((t1 - t0) / TICK) + 1);
  const P = mine.length;
  const w: Watch = {
    round,
    t0,
    tick: TICK,
    ticks,
    people: mine.map((tr) => tr.person),
    side: mine.map((tr) => sideOf(tr.person)),
    eye: new Float32Array(ticks * P * 3).fill(NaN),
    yaw: new Float32Array(ticks * P),
    free: new Uint8Array(ticks * P * RAYS),
    seen: sides.map(() => new Uint16Array(plan.n).fill(NEVER)),
    sides: [...sides],
  };
  const inside = doors.filter((_, i) => [0, 1].some((s) => plan.sides[i * 2 + s] >= 0 && !plan.rooms[plan.sides[i * 2 + s]].outside));
  mine.forEach((tr, q) => {
    const seen = w.seen[sides.indexOf(sideOf(tr.person))];
    for (let k = 0; k < ticks; k++) {
      const t = t0 + k * TICK;
      const p = posAt(tr, t);
      if (!p || isDown(tr, t)) continue;
      const r = roomAt(plan, p[0], p[1] - feet, p[2]);
      if ((r < 0 || plan.rooms[r].outside) && !inside.some((d) => flat(d.at, p) < BESIDE && Math.abs(d.at[1] - p[1] + feet) < 2)) continue;
      const v = viewAt(tr, t);
      const eye = eyeAt(sight, tr, t, feet);
      if (!v || !eye || Math.abs(v[1]) > STEEP) continue;
      const o = k * P + q;
      w.eye.set(eye, o * 3);
      w.yaw[o] = v[0];
      fanOf(sight, eye, v[0], t, round, w.free, o * RAYS);
      const at = Math.min(NEVER - 1, Math.round((t - t0) * 10));
      eachSeen(plan, eye, 0, v[0], w.free, o * RAYS, (n) => {
        if (at < seen[n]) seen[n] = at;
      });
    }
  });
  return w;
}

/** Whether somebody looked at a doorway, or stood in it: a line from the eyes to the middle of the opening. */
export function watchesDoor(sight: Sight, w: Watch, k: number, q: number, d: Door, half = FAN_HALF): boolean {
  const o = k * w.people.length + q;
  const e = o * 3;
  if (k < 0 || k >= w.ticks || Number.isNaN(w.eye[e])) return false;
  const eye: V3 = [w.eye[e], w.eye[e + 1], w.eye[e + 2]];
  if (Math.abs(eye[1] - 1.3 - d.at[1]) > 1.6) return false;
  const far = flat(eye, d.at);
  if (far < 0.8) return true;
  if (far > FAR || Math.abs(wrap(yawTo(eye, d.at) - w.yaw[o])) > half) return false;
  // Up to just before the leaf, on one's own side of it.
  const s = Math.sign((eye[0] - d.at[0]) * d.through[0] + (eye[2] - d.at[2]) * d.through[1]) || 1;
  return sight.clear(eye, [d.at[0] + d.through[0] * 0.35 * s, d.at[1] + 1.3, d.at[2] + d.through[1] * 0.35 * s], w.t0 + k * w.tick, w.round);
}

export interface Hold {
  person: number;
  door: number;
  t0: number;
  t1: number;
  at: V3;
}
/** Looks at a doorway this straight, for this long, without going anywhere: holds it. */
const HOLD_HALF = (12 * Math.PI) / 180;
export const HOLD_FOR = 5;
const HOLD_STILL = 0.8;
const HOLD_GAP = 3;

/** Who held which doorway for how long. */
export function holdsOf(sight: Sight, w: Watch, doors: readonly Door[]): Hold[] {
  const out: Hold[] = [];
  const P = w.people.length;
  for (let q = 0; q < P; q++) {
    let open: { door: number; k0: number; last: number; at: V3 } | null = null;
    const close = () => {
      if (open && (open.last - open.k0) * w.tick >= HOLD_FOR) out.push({ person: w.people[q], door: open.door, t0: w.t0 + open.k0 * w.tick, t1: w.t0 + open.last * w.tick, at: open.at });
      open = null;
    };
    for (let k = 0; k < w.ticks; k++) {
      const e = (k * P + q) * 3;
      const eye: V3 = [w.eye[e], w.eye[e + 1], w.eye[e + 2]];
      if (Number.isNaN(eye[0])) {
        close();
        continue;
      }
      if (open && flat(open.at, eye) > HOLD_STILL) close();
      if (open && watchesDoor(sight, w, k, q, doors[open.door], HOLD_HALF)) {
        open.last = k;
        continue;
      }
      if (open && k - open.last < HOLD_GAP) continue;
      close();
      // Somewhere else by the time it would count as a hold: no lines needed.
      const later = (Math.min(w.ticks - 1, k + Math.round(HOLD_FOR / w.tick)) * P + q) * 3;
      if (!(Math.hypot(w.eye[later] - eye[0], w.eye[later + 2] - eye[2]) <= HOLD_STILL)) continue;
      let best = -1;
      let off: number = HOLD_HALF;
      doors.forEach((d, i) => {
        const far = flat(eye, d.at);
        if (far < 1.2 || far > FAR) return;
        const a = Math.abs(wrap(yawTo(eye, d.at) - w.yaw[k * P + q]));
        if (a < off && watchesDoor(sight, w, k, q, d, HOLD_HALF)) [best, off] = [i, a];
      });
      if (best >= 0) open = { door: best, k0: k, last: k, at: eye };
    }
    close();
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

/** Squares of floor in one piece, the biggest piece first. */
export function pieces(p: FloorPlan, nodes: readonly number[]): number[][] {
  const left = new Set(nodes);
  const out: number[][] = [];
  for (const n of nodes) {
    if (!left.delete(n)) continue;
    const all = [n];
    for (const m of all) {
      const c = p.col[m];
      for (const o of [c % p.w > 0 ? c - 1 : -1, c % p.w < p.w - 1 ? c + 1 : -1, c - p.w, c + p.w]) {
        if (o < 0 || o >= p.w * p.h) continue;
        for (let q = p.first[o]; q >= 0; q = p.next[q]) if (Math.abs(p.y[q] - p.y[m]) < 0.5 && left.delete(q)) all.push(q);
      }
    }
    out.push(all);
  }
  return out.sort((a, b) => b.length - a.length);
}

export const middle = (p: FloorPlan, nodes: readonly number[]): V3 => {
  const c = nodes.reduce((s, n) => { const q = centre(p, n); return [s[0] + q[0], s[1] + q[1], s[2] + q[2]]; }, [0, 0, 0]).map((v) => v / nodes.length);
  // The square nearest the middle: a bent piece's middle lies outside it.
  let best = nodes[0];
  let off = Infinity;
  for (const n of nodes) {
    const q = centre(p, n);
    const d = Math.hypot(q[0] - c[0], q[2] - c[2]);
    if (d < off) [best, off] = [n, d];
  }
  return centre(p, best);
};
