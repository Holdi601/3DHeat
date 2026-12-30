/**
 * How a recorded shot missed someone (docs/near-misses.md): the geometry the page's own readers share (Arma's OCAP
 * recordings, Tacview's). A path is a few points in time; the one it passed is a box that moves and turns. Used by
 * `src/data/ocapNearMiss.ts` and `src/data/acmiNearMiss.ts`; Node runs it as it is (tools/acmi-to-parquet.mjs).
 *
 * The kinds, as every converter writes them:
 *
 *   over, under, beside  the path flew past: by the face of the box it passed nearest, in the target's own frame
 *   short, over, beside  it struck the ground and that was as near as it came: before the target along the line of
 *                        fire, behind it, or off to its side, by the larger of the two
 *   cover                it was stopped before it came by, and not by the ground
 *
 * Metres, z up. The frame of a target: forward, up, right.
 */

export type Vec = readonly [number, number, number];

/** A box round its owner's recorded point, metres: half length and width, and how far it reaches under and over the point. */
export interface Body {
  hl: number;
  hw: number;
  bottom: number;
  top: number;
}

/** Three unit rows: the target's forward, up and right in the world (x, y level, z up). */
export type Frame = readonly [Vec, Vec, Vec];

const D = Math.PI / 180;

/** The frame of a heading (degrees clockwise from +y), pitch (nose up) and roll (right side down); level without them. */
export function frameOf(head: number, pitch = 0, roll = 0): Frame {
  const y = (Number.isFinite(head) ? head : 0) * D, p = (Number.isFinite(pitch) ? pitch : 0) * D, r = (Number.isFinite(roll) ? roll : 0) * D;
  const sy = Math.sin(y), cy = Math.cos(y), sp = Math.sin(p), cp = Math.cos(p), sr = Math.sin(r), cr = Math.cos(r);
  const r0: Vec = [cy, -sy, 0];
  const u0: Vec = [-sy * sp, -cy * sp, cp];
  return [
    [sy * cp, cy * cp, sp],
    [r0[0] * sr + u0[0] * cr, r0[1] * sr + u0[1] * cr, u0[2] * cr],
    [r0[0] * cr - u0[0] * sr, r0[1] * cr - u0[1] * sr, -u0[2] * sr],
  ];
}

/** A world offset in a frame: forward, up, right. */
export function inFrame(f: Frame, x: number, y: number, z: number): [number, number, number] {
  return [f[0][0] * x + f[0][1] * y + f[0][2] * z, f[1][0] * x + f[1][1] * y + f[1][2] * z, f[2][0] * x + f[2][1] * y + f[2][2] * z];
}

/** Metres from a point (forward, up, right of the target's point) to its box; 0 inside. */
export function boxGap(b: Body, f: number, u: number, r: number): number {
  const a = Math.max(Math.abs(f) - b.hl, 0);
  const c = Math.max(b.bottom - u, u - b.top, 0);
  const e = Math.max(Math.abs(r) - b.hw, 0);
  return Math.sqrt(a * a + c * c + e * e);
}

/** One straight piece of a path against one target: where on it (0..1) it came nearest, the gap, and the offset there. */
export interface Near {
  s: number;
  gap: number;
  /** Forward, up, right of the target's point. */
  at: [number, number, number];
}

/**
 * The nearest approach of a piece of path to a box: the piece runs from offset `a` to offset `b` from the target's
 * point (the target's own motion already taken off), in the target's frame. The gap to a box along a line is
 * convex, so the search closes in on its one low.
 */
export function nearest(body: Body, a: Vec, b: Vec): Near {
  const gapAt = (s: number) => boxGap(body, a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s);
  let lo = 0, hi = 1;
  // To a millimetre over the longest pieces met (some hundred metres).
  for (let i = 0; i < 44; i++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (gapAt(m1) <= gapAt(m2)) hi = m2;
    else lo = m1;
  }
  let s = (lo + hi) / 2;
  let gap = gapAt(s);
  // The ends themselves: the low of a piece that only comes closer, or only leaves.
  for (const e of [0, 1]) {
    const g = gapAt(e);
    if (g <= gap + 1e-9) {
      s = e;
      gap = g;
    }
  }
  return { s, gap, at: [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s] };
}

export type PassKind = 'over' | 'under' | 'beside' | 'short' | 'cover';

/** The row's miss columns (docs/near-misses.md). */
export interface Miss {
  kind: PassKind;
  distance: number;
  right: number;
  up: number;
  fwd: number;
  /** `short`: how far over (+) or under (-) the target's middle the path would have passed; else NaN. */
  passUp: number;
}

/** The miss of a path that flew past: the face of the box it passed nearest says the kind. */
export function passed(body: Body, n: Near): Miss {
  const [f, u, r] = n.at;
  const mid = (body.bottom + body.top) / 2;
  const side = Math.max(Math.abs(f) - body.hl, Math.abs(r) - body.hw);
  const over = u - body.top, under = body.bottom - u;
  const kind = over > 0 && over >= side ? 'over' : under > 0 && under >= side ? 'under' : 'beside';
  return { kind, distance: n.gap, right: r, up: u - mid, fwd: f, passUp: NaN };
}

/**
 * The miss of a shot that struck the ground nearer the target than it ever flew. `e`: the impact from the target's
 * point, in the world; `v`: the way the shot came in (world, any length; NaN heights allowed: no slope known).
 * `line`: the line of fire on the ground where the way in says none (a bomb falling straight down).
 */
export function landed(body: Body, frame: Frame, e: Vec, v: Vec, line: readonly [number, number]): Miss {
  const at = inFrame(frame, e[0], e[1], e[2]);
  const mid = (body.bottom + body.top) / 2;
  const h = Math.hypot(v[0], v[1]);
  let dx = v[0], dy = v[1], n = h;
  if (!(h > 0.05 * Math.abs(v[2] || 0)) || !(h > 1e-9)) {
    [dx, dy] = line;
    n = Math.hypot(dx, dy);
  }
  if (n > 1e-9) {
    dx /= n;
    dy /= n;
  } else {
    dx = 1;
    dy = 0;
  }
  const along = e[0] * dx + e[1] * dy;
  const side = Math.abs(e[0] * dy - e[1] * dx);
  // Half the box's reach along the line of fire and across it (its turn on the ground only).
  const [fx, fy] = [frame[0][0], frame[0][1]];
  const fl = Math.hypot(fx, fy) || 1;
  const c = Math.abs((fx * dx + fy * dy) / fl), s = Math.sqrt(Math.max(0, 1 - c * c));
  const offAlong = Math.abs(along) - (body.hl * c + body.hw * s);
  const offSide = side - (body.hl * s + body.hw * c);
  const kind = offSide > offAlong ? 'beside' : along < 0 ? 'short' : 'over';
  let passUp = NaN;
  // The way in carried on to abreast of the target's middle.
  if (kind === 'short' && h > 1e-9) passUp = e[2] + (v[2] / h) * -along - mid;
  // On the ground: from the box's outline to the impact.
  const distance = Math.hypot(Math.max(Math.abs(at[0]) - body.hl, 0), Math.max(Math.abs(at[2]) - body.hw, 0));
  return { kind, distance, right: at[2], up: at[1] - mid, fwd: at[0], passUp };
}

/**
 * A shot stopped before it came by, not by the ground: what its way carried on would have passed by (0: it would
 * have hit), or null where the way led away from the target or it was further than `reach` on.
 */
export function covered(body: Body, frame: Frame, e: Vec, v: Vec, reach: number): Miss | null {
  const h = Math.hypot(v[0], v[1], v[2]);
  if (!(h > 1e-9)) return null;
  const k = reach / h;
  const n = nearest(body, inFrame(frame, e[0], e[1], e[2]), inFrame(frame, e[0] + v[0] * k, e[1] + v[1] * k, e[2] + v[2] * k));
  // Led away, or not yet there after `reach` metres: too far off to be its cover.
  if (n.s <= 0 || n.s >= 1) return null;
  const mid = (body.bottom + body.top) / 2;
  return { kind: 'cover', distance: n.gap, right: n.at[2], up: n.at[1] - mid, fwd: n.at[0], passUp: NaN };
}
