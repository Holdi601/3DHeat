/**
 * How a figure turns while it plays a route: never in one jump at a
 * waypoint, but round it, as a person, a tank or an aircraft turns. A
 * route is one line (its points, or the ways led over the ground between
 * them), and the heading at a place on it is the way from a little behind
 * to a little ahead of it - `radius` either side, about the figure's own
 * turning room - so a corner is rounded over that stretch and a gentle
 * curve keeps its shape. Aircraft also climb and dive with the line and
 * bank into their turns.
 *
 * Everything here is a pure function of the plan and the moment, so every
 * member of a shared board sees the same turn at the same time.
 */

import { CATALOG } from '../figures/catalog';
import { wrapAngle } from './keyframes';
import type { Vec3 } from './plan';

/** A route's line and the distance along it each piece starts at; `starts[i]` is where waypoint `i` is. */
export interface TurnPath {
  pts: Vec3[];
  /** Distance along the line to each of `pts`. */
  cum: number[];
  /** Distance along the line to each waypoint of the route. */
  starts: number[];
  total: number;
}

const cache = new WeakMap<object, TurnPath>();

/**
 * The line a route is played along: each piece between two waypoints its
 * led way (`legs[i]`) where it has one, else straight. Kept per `key` (the
 * route's legs, or points, array).
 */
export function turnPath(points: Vec3[], legs: (Vec3[] | null)[] | null | undefined, key: object = legs ?? points): TurnPath {
  const hit = cache.get(key);
  if (hit && hit.starts.length === points.length) return hit;
  const pts: Vec3[] = [];
  const starts: number[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const piece = legs?.[i] && legs[i]!.length >= 2 ? legs[i]! : [points[i], points[i + 1]];
    starts.push(pts.length);
    for (let k = pts.length ? 1 : 0; k < piece.length; k++) pts.push(piece[k]);
  }
  if (points.length === 1) pts.push(points[0]);
  starts.push(Math.max(0, pts.length - 1));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  // A waypoint's distance along the line: where its piece starts.
  const out: TurnPath = { pts, cum, starts: starts.map((k) => cum[k] ?? 0), total: cum[cum.length - 1] ?? 0 };
  cache.set(key, out);
  return out;
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

/** The point `s` along a line (clamped to its ends). */
export function pointOn(p: TurnPath, s: number): Vec3 {
  const { pts, cum } = p;
  if (pts.length === 0) return { x: 0, y: 0, z: 0 };
  if (s <= 0 || pts.length === 1) return pts[0];
  if (s >= p.total) return pts[pts.length - 1];
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const len = cum[hi] - cum[lo];
  const t = len > 0 ? (s - cum[lo]) / len : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

/** The heading (box yaw: 0 along -z, pi/2 along +x) of the line at its piece holding `s`, for where the rounded way is too short to say. */
function pieceYaw(p: TurnPath, s: number): number | null {
  const { pts, cum } = p;
  let i = 0;
  while (i + 2 < pts.length && cum[i + 1] <= s) i++;
  // The nearest piece that goes somewhere on the ground, forwards then back.
  for (let k = i; k + 1 < pts.length; k++) if (Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].z - pts[k].z) > 1e-6) return headingOf(pts[k], pts[k + 1]);
  for (let k = Math.min(i, pts.length - 2); k >= 0; k--) if (Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].z - pts[k].z) > 1e-6) return headingOf(pts[k], pts[k + 1]);
  return null;
}

export const headingOf = (a: Vec3, b: Vec3) => Math.atan2(b.x - a.x, -(b.z - a.z));

/** The heading at `s` along a line, rounded over `radius` either side; null for a line that goes nowhere on the ground. */
export function turnYaw(p: TurnPath, s: number, radius: number): number | null {
  const r = Math.max(1e-6, radius);
  const a = pointOn(p, s - r);
  const b = pointOn(p, s + r);
  const flat = Math.hypot(b.x - a.x, b.z - a.z);
  // Where the way doubles back on itself the rounded way is short: the piece's own heading then.
  if (flat > r * 0.2) return headingOf(a, b);
  return pieceYaw(p, s);
}

/** The climb (radians, nose up positive) at `s` along a line, over the same stretch as its heading. */
export function climbAt(p: TurnPath, s: number, radius: number): number {
  const r = Math.max(1e-6, radius);
  const a = pointOn(p, s - r);
  const b = pointOn(p, s + r);
  const flat = Math.hypot(b.x - a.x, b.z - a.z);
  return flat > 1e-9 ? Math.atan2(b.y - a.y, flat) : 0;
}

/** How hard the line turns at `s`: the heading's change over the stretch round it (radians, right positive). */
export function turnAmount(p: TurnPath, s: number, radius: number): number {
  const a = turnYaw(p, s - radius, radius);
  const b = turnYaw(p, s + radius, radius);
  return a === null || b === null ? 0 : wrapAngle(b - a);
}

/** Smooth 0..1 ramp. */
export function ease(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/** From angle `a` towards `b` the short way round, share `k` (0..1). */
export function blendAngle(a: number, b: number, k: number): number {
  return wrapAngle(a + wrapAngle(b - a) * Math.max(0, Math.min(1, k)));
}

/**
 * Metres a figure of a kind takes to turn round a corner, either side of
 * it: a person on the spot, a vehicle about its length, an aircraft wide.
 */
export function turnRadius(kind: string): number {
  const d = CATALOG[kind]?.domain;
  switch (d) {
    case 'person':
      return 0.6;
    case 'ground':
      return 3;
    case 'sea':
      return 25;
    case 'heli':
      return 25;
    case 'air':
      return 150;
    case 'missile':
      return 20;
    default:
      return 0.6;
  }
}

/** Whether a kind flies: its routes keep their height, and it climbs, dives and banks along them. */
export function flies(kind: string): boolean {
  const d = CATALOG[kind]?.domain;
  return d === 'air' || d === 'heli' || d === 'missile';
}

/** How far to bank (radians, right side down positive) for a turn of `amount` over the turning stretch: aircraft hard, helicopters less. */
export function bankFor(kind: string, amount: number): number {
  const d = CATALOG[kind]?.domain;
  const k = d === 'air' || d === 'missile' ? 0.9 : d === 'heli' ? 0.45 : 0;
  return Math.max(-1.1, Math.min(1.1, amount * k));
}

/**
 * The usual height above the ground, metres, a flying kind's waypoints are
 * drawn at (the Route options change it): helicopters low, aircraft higher.
 */
export function cruiseHeight(kind: string): number {
  const d = CATALOG[kind]?.domain;
  return d === 'heli' ? 60 : d === 'air' || d === 'missile' ? 300 : 0;
}
