/**
 * The ground an ability covers, at its true size, from the game's own numbers (the catalogue's `area`): a circle, a
 * line (a wave, a hook), a cone, a ring, a wall. Pure: the outline at a moment, in the view's coordinates (y up),
 * lying on the ground its place names. What needs a direction the recording does not give is not drawn.
 */

export type LevelNumber = number | number[];
export type Vec3 = readonly [number, number, number];

export interface AbilityArea {
  shape: 'circle' | 'line' | 'cone' | 'ring' | 'wall';
  /** Round the point aimed at, the hero, or the unit hit. */
  at: 'point' | 'self' | 'target';
  radius?: LevelNumber;
  /** A ring's inner edge; of a circle: how far its whole effect reaches. */
  inner?: LevelNumber;
  /** A line's or a wall's whole width, at the hero and (where it opens) at its far end. */
  width?: LevelNumber;
  widthEnd?: LevelNumber;
  length?: LevelNumber;
  /** A cone's whole angle, degrees. */
  angle?: LevelNumber;
  /** Its radius afterwards: to a size in so many seconds, or by so much every so often. */
  grows?: { to?: LevelNumber; seconds?: LevelNumber; by?: LevelNumber; every?: LevelNumber };
}

/** The number at a level (1 = first); a level past the list takes its last. Null: none, or not above 0. */
export function atLevel(v: LevelNumber | undefined, level: number): number | null {
  const n = Array.isArray(v) ? v[Math.min(Math.max(level, 1), v.length) - 1] : v;
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : null;
}

/** An area's radius `since` seconds after it went off, in the game's units; null: it has none. */
export function radiusAt(a: AbilityArea, level: number, since: number): number | null {
  const r = atLevel(a.radius, level);
  const to = atLevel(a.grows?.to, level);
  const seconds = atLevel(a.grows?.seconds, level);
  if (to !== null && seconds !== null) return (r ?? 0) + (to - (r ?? 0)) * Math.min(1, Math.max(0, since / seconds)) || null;
  const by = atLevel(a.grows?.by, level);
  const every = atLevel(a.grows?.every, level);
  if (r !== null && by !== null && every !== null) return r + by * Math.floor(Math.max(0, since) / every);
  return r;
}

const TAU = 2 * Math.PI;

/** A closed circle round `at`. `part` 0..1: only so much of it. */
export function circle(at: Vec3, radius: number, corners: number, part = 1): Vec3[] {
  const n = Math.max(1, Math.round(corners * Math.min(1, part)));
  return Array.from({ length: n + 1 }, (_, i): Vec3 => {
    const a = (i / corners) * TAU;
    return [at[0] + Math.sin(a) * radius, at[1], at[2] - Math.cos(a) * radius];
  });
}

/** The way from one point to another over the ground, one long; null: none (the same place). */
export function wayTo(from: Vec3, to: Vec3 | null): [number, number] | null {
  if (!to) return null;
  const [x, z] = [to[0] - from[0], to[2] - from[2]];
  const l = Math.hypot(x, z);
  return l > 1e-6 ? [x / l, z / l] : null;
}

export interface Placed {
  /** Where the hero stood. */
  hero: Vec3;
  /** The point aimed at, or the unit hit; null: the recording has neither. */
  to: Vec3 | null;
  /** The way the hero looked, where recorded; used where `to` gives none. */
  dir: Vec3 | null;
  level: number;
  /** Seconds since it went off. */
  since: number;
  /** World units one of the game's lengths takes. */
  scale: number;
  corners: number;
}

/** The outline lying on the ground (closed: its last point is its first); null: a length, a place or a direction is missing. */
export function areaOutline(a: AbilityArea, p: Placed): Vec3[] | null {
  const n = (v: LevelNumber | undefined) => {
    const x = atLevel(v, p.level);
    return x === null ? null : x * p.scale;
  };
  const centre = a.at === 'self' ? p.hero : p.to;
  if (a.shape === 'circle' || a.shape === 'ring') {
    const r = radiusAt(a, p.level, p.since);
    return r === null || !centre ? null : circle(centre, r * p.scale, p.corners);
  }
  const way = wayTo(p.hero, p.to) ?? (p.dir ? wayTo([0, 0, 0], p.dir) : null);
  if (!way) return null;
  const [x, z] = way;
  const put = (along: number, side: number, from: Vec3): Vec3 => [from[0] + x * along - z * side, from[1], from[2] + z * along + x * side];
  if (a.shape === 'cone') {
    const [length, angle] = [n(a.length), atLevel(a.angle, p.level)];
    if (length === null || angle === null) return null;
    const half = (Math.min(360, angle) * Math.PI) / 360;
    const steps = Math.max(2, Math.round((p.corners * half) / Math.PI));
    const arc = Array.from({ length: steps + 1 }, (_, i) => {
      const t = -half + (2 * half * i) / steps;
      return put(Math.cos(t) * length, Math.sin(t) * length, p.hero);
    });
    return [p.hero, ...arc, p.hero];
  }
  const width = n(a.width);
  if (width === null) return null;
  if (a.shape === 'wall') {
    // It stands across the way it was thrown, where it was aimed at.
    if (!centre) return null;
    const deep = Math.max(width * 0.02, 1e-6);
    return [put(-deep, -width / 2, centre), put(-deep, width / 2, centre), put(deep, width / 2, centre), put(deep, -width / 2, centre), put(-deep, -width / 2, centre)];
  }
  const length = n(a.length);
  if (length === null) return null;
  const end = n(a.widthEnd) ?? width;
  return [put(0, -width / 2, p.hero), put(length, -end / 2, p.hero), put(length, end / 2, p.hero), put(0, width / 2, p.hero), put(0, -width / 2, p.hero)];
}
