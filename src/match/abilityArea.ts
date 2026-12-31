/**
 * The ground an ability covers, at its true size, from the game's own numbers (the catalogue's `area`): a circle, a
 * line (a wave, a hook), a cone, a ring, a wall. Pure: its shape at a moment, in the view's coordinates (y up),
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
  /** What it does there, where the game's files say (`smoke`, `emp`, `damage` ...). */
  what?: string;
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
}

/**
 * The ground covered as numbers, in world units, lying flat at `y`: a circle (`a` its radius), a ring (`b` its inner
 * radius), a cone from its tip (`a` how far, `b` half its angle in radians), a line from its start (`a` how long, `b`
 * and `c` half its width there and at its end). `dx`, `dz`: the way a cone or a line goes, one long.
 */
export interface GroundShape {
  shape: 'circle' | 'ring' | 'cone' | 'line';
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  a: number;
  b: number;
  c: number;
}

/** The ground a use covers; null: a length, a place or a direction is missing. `out` is filled and returned. */
export function shapeOf(a: AbilityArea, p: Placed, out: GroundShape): GroundShape | null {
  const n = (v: LevelNumber | undefined) => {
    const x = atLevel(v, p.level);
    return x === null ? null : x * p.scale;
  };
  const centre = a.at === 'self' ? p.hero : p.to;
  const put = (shape: GroundShape['shape'], x: number, y: number, z: number, way: readonly [number, number], la: number, lb: number, lc: number): GroundShape => {
    [out.shape, out.x, out.y, out.z] = [shape, x, y, z];
    [out.dx, out.dz, out.a, out.b, out.c] = [way[0], way[1], la, lb, lc];
    return out;
  };
  if (a.shape === 'circle' || a.shape === 'ring') {
    const r = radiusAt(a, p.level, p.since);
    if (r === null || !centre) return null;
    const inner = a.shape === 'ring' ? n(a.inner) : null;
    return put(inner !== null && inner < r * p.scale ? 'ring' : 'circle', centre[0], centre[1], centre[2], NORTH, r * p.scale, inner ?? 0, 0);
  }
  const way = wayTo(p.hero, p.to) ?? (p.dir ? wayTo([0, 0, 0], p.dir) : null);
  if (!way) return null;
  if (a.shape === 'cone') {
    const [length, angle] = [n(a.length), atLevel(a.angle, p.level)];
    if (length === null || angle === null) return null;
    return put('cone', p.hero[0], p.hero[1], p.hero[2], way, length, (Math.min(360, angle) * Math.PI) / 360, 0);
  }
  const width = n(a.width);
  if (width === null) return null;
  if (a.shape === 'wall') {
    // It stands across the way it was thrown, where it was aimed at.
    if (!centre) return null;
    const across: [number, number] = [-way[1], way[0]];
    const deep = Math.max(width * 0.02, 1e-6);
    return put('line', centre[0] - (across[0] * width) / 2, centre[1], centre[2] - (across[1] * width) / 2, across, width, deep, deep);
  }
  const length = n(a.length);
  if (length === null) return null;
  return put('line', p.hero[0], p.hero[1], p.hero[2], way, length, width / 2, (n(a.widthEnd) ?? width) / 2);
}
const NORTH = [1, 0] as const;
