/**
 * The angles of a room at the moment of entry: a fan of directions from just inside the doorway, as deep as the
 * walls let it be, and which of them somebody of the team looked along in the first two seconds.
 */

import { dirOf, eyeAt, indexAt, isDown, lift, posAt, viewAt, wrap, yawTo } from './kit';
import type { Sight } from './sight';
import type { Door, Track, V3 } from './types';
import { fanOf, inFan, RAYS } from './watch';

/** How long after the first through the door the angles are watched, s, and how long a look must last. */
export const WATCH = 2;
/** How long after the first through the door it is followed whether somebody looked there after all, s. */
export const LOOKED = 10;
const LOOK_FOR = 0.2;
const TICK = 0.1;
/** The fan: 95 deg to each side in steps of 5, 12 m deep in steps of 1.5. */
const FAN = 95;
const STEP = 5;
const DEEP = 12;
const RING = 1.5;
/** From this width and depth an open angle is told. */
export const MIN_ANGLE = 20;
const MIN_DEPTH = 2;

export interface OpenAngle {
  /** Degrees from straight ahead, right positive. */
  from: number;
  to: number;
  depth: number;
  area: number;
  /** Seconds until somebody looked there, from the first through the door; Infinity when nobody did in 10 s. */
  open: number;
  /** Opponents who stood in it in the first seconds, in plain line from the doorway. */
  inside: number[];
  rim: V3[];
}
export interface Cover {
  from: V3;
  /** Share of the fan's area looked at in time, 0..1. */
  looked: number;
  /** All of it, m2. */
  area: number;
  open: OpenAngle[];
}

/** Whether there is anything overhead on the far side of the doorway: a room, not the street. */
export function roofed(sight: Sight, d: Door, dir: 1 | -1): boolean {
  let hits = 0;
  for (const k of [1, 2, 3.5]) {
    const o: V3 = [d.at[0] + d.through[0] * dir * k, d.at[1] + 1.5, d.at[2] + d.through[1] * dir * k];
    if (sight.reach(o, [0, 1, 0], 9, -Infinity, -1) < 9) hits++;
  }
  return hits >= 2;
}

export function coverOf(sight: Sight, d: Door, dir: 1 | -1, t0: number, round: number, team: readonly Track[], foes: readonly Track[], feet: number): Cover {
  const from: V3 = [d.at[0] + d.through[0] * dir * 0.5, d.at[1] + 1.5, d.at[2] + d.through[1] * dir * 0.5];
  const ahead = Math.atan2(d.through[0] * dir, -d.through[1] * dir);
  const bins: { a: number; yaw: number; depth: number; pts: V3[] }[] = [];
  for (let a = -FAN; a <= FAN; a += STEP) {
    const yaw = ahead + (a * Math.PI) / 180;
    const depth = sight.level(from, Math.sin(yaw), -Math.cos(yaw), DEEP, t0, round);
    const pts: V3[] = [];
    const u = dirOf(yaw, 0);
    for (let r = RING; r < depth - 0.25; r += RING) pts.push([from[0] + u[0] * r, from[1] - 0.2, from[2] + u[2] * r]);
    bins.push({ a, yaw, depth, pts });
  }
  // Seconds each point was looked at in time, and when first.
  const seen = bins.map((b) => new Float32Array(b.pts.length));
  const first = bins.map((b) => new Float32Array(b.pts.length).fill(Infinity));
  const free = new Uint8Array(RAYS);
  const look = (t: number, note: boolean) => {
    for (const tr of team) {
      if (isDown(tr, t) || indexAt(tr, t) < 0) continue;
      const eye = eyeAt(sight, tr, t, feet);
      const v = viewAt(tr, t);
      if (!eye || !v || Math.hypot(eye[0] - from[0], eye[2] - from[2]) > 20) continue;
      fanOf(sight, eye, v[0], t, round, free, 0, 25);
      bins.forEach((b, i) =>
        b.pts.forEach((q, k) => {
          if (Number.isFinite(first[i][k]) && (!note || seen[i][k] >= LOOK_FOR)) return;
          if (!inFan(free, 0, v[0], q[0] - eye[0], q[2] - eye[2])) return;
          if (t < first[i][k]) first[i][k] = t;
          if (note) seen[i][k] += TICK;
        }),
      );
    }
  };
  for (let t = t0; t <= t0 + WATCH + 1e-6; t += TICK) look(t, true);
  bins.forEach((_, i) => seen[i].forEach((s, k) => s < LOOK_FOR - 1e-3 && (first[i][k] = Infinity)));
  const openBin = bins.map((b, i) => b.pts.length > 0 && b.depth >= MIN_DEPTH && seen[i].filter((s) => s < LOOK_FOR - 1e-3).length * 2 > b.pts.length);
  let area = 0;
  let looked = 0;
  bins.forEach((b, i) =>
    b.pts.forEach((_, k) => {
      const w = (k + 1) * RING * RING * ((STEP * Math.PI) / 180);
      area += w;
      if (seen[i][k] >= LOOK_FOR - 1e-3) looked += w;
    }),
  );
  const open: OpenAngle[] = [];
  for (let i = 0; i < bins.length; i++) {
    if (!openBin[i]) continue;
    let j = i;
    while (j + 1 < bins.length && openBin[j + 1]) j++;
    const run = bins.slice(i, j + 1);
    if (run.length * STEP >= MIN_ANGLE) {
      const lo = run[0].a - STEP / 2;
      const hi = run[run.length - 1].a + STEP / 2;
      const rim = run.map((b): V3 => {
        const u = dirOf(b.yaw, 0);
        return [from[0] + u[0] * b.depth, from[1], from[2] + u[2] * b.depth];
      });
      const inside: number[] = [];
      for (const f of foes) {
        for (let t = t0; t <= t0 + WATCH; t += 0.25) {
          const p = posAt(f, t);
          if (!p || isDown(f, t)) continue;
          const chest = lift(p, 1.25 - feet);
          const off = (wrap(yawTo(from, chest) - ahead) * 180) / Math.PI;
          const far = Math.hypot(chest[0] - from[0], chest[2] - from[2]);
          if (off < lo || off > hi || far > DEEP || Math.abs(chest[1] - from[1]) > 1.5 || !sight.clear(from, chest, t, round)) continue;
          inside.push(f.person);
          break;
        }
      }
      open.push({ from: lo, to: hi, depth: Math.max(...run.map((b) => b.depth)), area: run.reduce((s, b) => s + (b.depth * b.depth * STEP * Math.PI) / 360, 0), open: Infinity, inside, rim });
    }
    i = j;
  }
  if (open.length) {
    // How long it stayed open: on past the first two seconds, half a second at a time.
    for (let t = t0 + WATCH; t <= t0 + LOOKED; t += 0.25) look(t, false);
    for (const o of open) {
      const ts: number[] = [];
      bins.forEach((b, i) => b.a >= o.from && b.a <= o.to && first[i].forEach((x) => ts.push(x)));
      ts.sort((a, b) => a - b);
      o.open = ts[ts.length >> 1] - t0;
    }
    open.sort((a, b) => b.inside.length - a.inside.length || b.area - a.area);
  }
  return { from, looked: area ? looked / area : 1, area, open };
}
