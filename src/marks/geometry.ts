/**
 * The marks as lines in the world at this moment: a mark on the ground where
 * it was drawn, a mark on a unit put back from the unit's frame by the unit's
 * pose now (`frame.ts`); a circle as a ring of points, an arrow with its head.
 * Pure: the overlay (ui/session/SessionLayer.tsx) projects the lines, the
 * native viewport takes them as world segments.
 */

import type { MarkAnchor, MarkPin, MarkStroke } from '../session/marks';
import { toWorld, type UnitFrame, type V3 } from './frame';

/** A unit's frame now, or null (no such unit, or not there yet). */
export type FrameOf = (person: number) => UnitFrame | null;

/** Points round a circle. */
const RING = 48;

/** Point `i` of a mark: from its anchor's frame when the unit is there, else where it was drawn. */
function pointOf(world: V3, a: MarkAnchor | null | undefined, i: number, frameOf: FrameOf): V3 {
  if (!a) return world;
  const fr = frameOf(a.on);
  if (!fr || a.rel.length < i * 3 + 3) return world;
  return toWorld(a.abs ? { ...fr, scale: 1 } : fr, a.rel[i * 3], a.rel[i * 3 + 1], a.rel[i * 3 + 2]);
}

/** The world points a stroke's own points stand for now (a pen line all of them, a shape its two). */
export function strokePoints(s: MarkStroke, frameOf: FrameOf): V3[] {
  const shape = s.shape ?? 'pen';
  if (shape === 'pen' || shape === 'highlight') {
    const a = s.on?.[0] ?? null;
    return s.points.map((p, i) => pointOf(p, a, i, frameOf));
  }
  // A shape's ends each their own: a line between two units follows both.
  return s.points.slice(0, 2).map((p, i) => pointOf(p, s.on?.[i] ?? null, 0, frameOf));
}

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: V3) => Math.hypot(a.x, a.y, a.z);
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const scaleV = (a: V3, k: number): V3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
function norm(a: V3): V3 {
  const l = len(a);
  return l > 1e-12 ? scaleV(a, 1 / l) : { x: 0, y: 1, z: 0 };
}

/** Up for a mark: the unit's up when its middle is on a unit, else the world's. */
function upOf(s: MarkStroke, frameOf: FrameOf): V3 {
  const a = s.on?.[0];
  const fr = a ? frameOf(a.on) : null;
  return fr ? norm({ x: fr.u[0], y: fr.u[1], z: fr.u[2] }) : { x: 0, y: 1, z: 0 };
}

/** A ring about `c` through the plane square to `up`, radius `r`. */
export function ring(c: V3, r: number, up: V3): V3[] {
  // Two directions in the plane.
  const helper = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const e1 = norm(cross(up, helper));
  const e2 = norm(cross(up, e1));
  const out: V3[] = [];
  for (let i = 0; i <= RING; i++) {
    const a = (i / RING) * Math.PI * 2;
    out.push(add(c, add(scaleV(e1, Math.cos(a) * r), scaleV(e2, Math.sin(a) * r))));
  }
  return out;
}

/** A stroke's lines in the world now: one for most, the shaft and the two sides of the head for an arrow. */
export function strokeLines(s: MarkStroke, frameOf: FrameOf): V3[][] {
  const pts = strokePoints(s, frameOf);
  if (pts.length < 2) return [];
  const shape = s.shape ?? 'pen';
  if (shape === 'pen' || shape === 'highlight' || shape === 'line') return [pts];
  const [p0, p1] = pts;
  if (shape === 'circle') {
    const up = upOf(s, frameOf);
    const d = sub(p1, p0);
    // The radius in the circle's plane (the edge point's height off it does not count).
    const along = d.x * up.x + d.y * up.y + d.z * up.z;
    const r = len(sub(d, scaleV(up, along)));
    return r > 0 ? [ring(p0, r, up)] : [];
  }
  // An arrow: its head a fifth of its length, opening sideways in the plane of the ground (or the unit's deck).
  const d = sub(p1, p0);
  const l = len(d);
  if (l <= 0) return [];
  const dir = scaleV(d, 1 / l);
  let side = cross(dir, upOf(s, frameOf));
  if (len(side) < 1e-6) side = cross(dir, { x: 1, y: 0, z: 0 });
  side = norm(side);
  const h = l * 0.2;
  const back = sub(p1, scaleV(dir, h));
  return [
    [p0, p1],
    [add(back, scaleV(side, h * 0.5)), p1, sub(back, scaleV(side, h * 0.5))],
  ];
}

/** Where a pin is now. */
export function pinPoint(p: MarkPin, frameOf: FrameOf): V3 {
  return pointOf(p.at, p.on ?? null, 0, frameOf);
}
