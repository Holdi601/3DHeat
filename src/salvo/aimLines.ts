/**
 * Where each shell of a volley ended against where it was aimed, and where the aim should have gone: the lines the
 * view draws from the aim point to every shell's end (`render/salvoLines.ts`), and the one correction arrow.
 * Pure: a volley in (`volleys.ts`), places and words' numbers out.
 *
 * - A shell's end is the replay's own where it holds one (an `impact` row with the shell's number: recorded); else,
 *   for a volley on the water, where the shell's recorded target point meets the water along the fall (the white
 *   cross the view always drew; calculated from the recorded point).
 * - Each end is called by where it lay against the target as the shells arrived, in the line of fire: `hit` on the
 *   target, `other` on another ship or unit, `short` before the target, `over` beyond it, `beside` to its side.
 * - The correction runs from the aim point to the lead point: where the target's course and speed at the shot would
 *   have taken it (what the shooter could know); where the converter gives no lead, to the target's middle as the
 *   shells arrived. Along the range it aims half the target's height up its side (on the water, that far beyond
 *   its middle over the fall's slope), and an aim anywhere up the side counts as on. Parts under a quarter of the
 *   target's length (up and down: the verdict's mark) are left out.
 */

import type { ShellEnd, Vec3, Volley } from './volleys';
import { isUpright, upLiftOf, UP_OFF } from './verdict';

export type EndKind = 'hit' | 'other' | 'short' | 'over' | 'beside' | 'free';

export interface AimEnd {
  /** World place. */
  at: Vec3;
  kind: EndKind;
  /** The replay's own end (an impact row); false: where the shell's recorded path meets the water. */
  recorded: boolean;
  /** Where the shell left the gun (world), where the rows say. */
  from: Vec3 | null;
}

/** Target lengths a miss must be off before the words say so (as the verdict). */
const ON = 0.25;
/** Lifted off the water so the lines are not lost in it (world units; as the layer). */
const LIFT = 0.05;

const fin = Number.isFinite;

/**
 * How an end lay against the target, in the line of fire: before or beyond the hull's reach along it, else beside.
 * Where it is off both ways, by the larger excess.
 */
export function endKind(v: Volley, at: Vec3, hit: boolean, onTarget: boolean, scale = 1): EndKind {
  if (onTarget) return 'hit';
  if (hit) return 'other';
  if (!v.target || !v.targetAt) return 'free';
  const dx = at[0] - v.targetAt[0];
  const dz = at[2] - v.targetAt[2];
  const a = dx * v.fwd[0] + dz * v.fwd[1];
  const s = dx * v.right[0] + dz * v.right[1];
  const L = (v.targetLength > 0 ? v.targetLength : 12) * scale;
  const B = (v.targetBeam > 0 ? v.targetBeam : L / scale / 8) * scale;
  const tf = v.targetFwd ?? v.fwd;
  const cosA = Math.abs(tf[0] * v.fwd[0] + tf[1] * v.fwd[1]);
  const cosS = Math.abs(tf[0] * v.right[0] + tf[1] * v.right[1]);
  const extAlong = (L / 2) * cosA + (B / 2) * cosS;
  const extSide = (L / 2) * cosS + (B / 2) * cosA;
  const overA = Math.abs(a) - extAlong;
  const overS = Math.abs(s) - extSide;
  if (overS > overA) return 'beside';
  return a < 0 ? 'short' : 'over';
}

/** Every shell's end (see the file's note), in shell order, then ends the rows give without a shell. */
export function aimEnds(v: Volley, scale = 1): AimEnd[] {
  const out: AimEnd[] = [];
  const used = new Set<ShellEnd>();
  const byShot = new Map<number, ShellEnd>();
  for (const e of v.ends) if (fin(e.shot) && !byShot.has(e.shot)) byShot.set(e.shot, e);
  const water = !isUpright(v) && v.ellipseSide > 0 && v.ellipseAlong > 0;
  const n = water ? v.shellH.length : 0;
  for (let i = 0; i < n; i++) {
    const id = v.shellId[i];
    const from = v.shellFrom[i] ?? null;
    const e = fin(id) ? byShot.get(id) : undefined;
    if (e) {
      used.add(e);
      out.push({ at: e.at, kind: endKind(v, e.at, e.hit, e.onTarget, scale), recorded: true, from });
      continue;
    }
    const s = v.shellH[i] * v.ellipseSide;
    const g = v.shellV[i] * v.ellipseAlong;
    const at: Vec3 = [v.aim[0] + v.right[0] * s + v.fwd[0] * g, v.aim[1] + LIFT, v.aim[2] + v.right[1] * s + v.fwd[1] * g];
    out.push({ at, kind: endKind(v, at, false, false, scale), recorded: false, from });
  }
  for (const e of v.ends) {
    if (used.has(e)) continue;
    out.push({ at: e.at, kind: endKind(v, e.at, e.hit, e.onTarget, scale), recorded: true, from: v.from });
  }
  return out;
}

export interface AimFix {
  /** Where the aim should have gone, world. */
  to: Vec3;
  /** Metres to move the aim: + further right, + further out (longer), + higher; 0 where within the mark. */
  side: number;
  range: number;
  up: number;
  /** Against the course the shooter could see (true), or the target's real place (no lead in the rows). */
  lead: boolean;
}

/** The correction from the aim point (see the file's note); null where there is no target or the aim was on. */
export function aimFix(v: Volley, scale = 1): AimFix | null {
  if (!v.target) return null;
  const m = v.unitMetres || 1;
  const L = v.targetLength > 0 ? v.targetLength : NaN;
  const lead = fin(v.leadSide);
  const sideOff = lead ? v.leadSide : v.aimSide;
  if (!fin(sideOff)) return null;
  const upright = isUpright(v);
  const rangeOff = upright ? NaN : lead && fin(v.leadRange) ? v.leadRange : v.aimRange;
  const upOff = upright && fin(v.aimUp) ? v.aimUp - upLiftOf(v) : NaN;
  const mark = fin(L) ? ON * L : 0;
  const upMark = fin(v.upOff) ? v.upOff : UP_OFF / m;
  // Along the range a shell still meets the target's side when aimed beyond its middle by up to its height over the
  // fall's slope (at close range, flat shells: hundreds of metres): the aim is on anywhere in that band, and best
  // at its middle (half the height up the side).
  const tanF = Math.tan(fin(v.fall) && v.fall > 0 ? v.fall : 0.2);
  const deep = v.targetHeight > 0 ? v.targetHeight / Math.max(tanF, 0.02) : 0;
  // Data units to move: the error turned round, left out within the mark.
  const side = Math.abs(sideOff) > mark ? -sideOff : 0;
  const range = fin(rangeOff) && (rangeOff < -mark || rangeOff > deep + mark) ? deep / 2 - rangeOff : 0;
  const up = fin(upOff) && Math.abs(upOff) > upMark ? -upOff : 0;
  if (!side && !range && !up) return null;
  const to: Vec3 = [
    v.aim[0] + (v.right[0] * side + v.fwd[0] * range) * scale,
    v.aim[1] + up * scale,
    v.aim[2] + (v.right[1] * side + v.fwd[1] * range) * scale,
  ];
  return { to, side: side * m, range: range * m, up: up * m, lead };
}

/** Seconds a kept volley stays after its shells land, at most (the last `KEEP_FADE` fading). */
export const KEEP_FOR = 60;
export const KEEP_FADE = 2;
/** The setting's range: how many of each shooter's volleys stay drawn. */
export const KEEP_MIN = 1;
export const KEEP_MAX = 10;

export interface Kept {
  v: Volley;
  /** The shooter's newest volley at the playhead (gets the arrow and its words). */
  newest: boolean;
  /** 0..1: fading out at the end of `KEEP_FOR`. */
  fade: number;
}

const landOf = (v: Volley): number => v.time + (fin(v.seconds) ? v.seconds : 10);

/**
 * The volleys drawn at `t`: of each shooter the last `keep` fired by then, each until `KEEP_FOR` seconds after its
 * shells land. `vs` sorted by time; `longest` the longest flight looked back over.
 */
export function keptVolleys(vs: readonly Volley[], t: number, keep: number, longest = 60): Kept[] {
  const k = Math.min(KEEP_MAX, Math.max(KEEP_MIN, Math.round(fin(keep) ? keep : 1)));
  let lo = 0;
  let hi = vs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (vs[m].time < t - longest - KEEP_FOR) lo = m + 1;
    else hi = m;
  }
  let end = lo;
  while (end < vs.length && vs[end].time <= t) end++;
  // Newest first, `k` per shooter.
  const count = new Map<number, number>();
  const out: Kept[] = [];
  for (let i = end - 1; i >= lo; i--) {
    const v = vs[i];
    const n = count.get(v.person) ?? 0;
    if (n >= k) continue;
    const last = landOf(v) + KEEP_FOR;
    if (t > last) continue;
    count.set(v.person, n + 1);
    out.push({ v, newest: n === 0, fade: t > last - KEEP_FADE ? Math.max(0, (last - t) / KEEP_FADE) : 1 });
  }
  return out.reverse();
}
