/**
 * Whether a table and its level lie the same way round (`frames.ts`): units stand on the ground and not in walls, and
 * they do so more often than with the table in mirror image. For tests and tools, over any game's table and level: it
 * knows nothing of either but points and triangles.
 *
 * The mirror image is judged as kindly as it can be: turned about the world's zero, as a wrong axis turns it, and about
 * the level's middle, whichever fits better; and each side with its own height of a unit's origin over its feet.
 */

/** A level's triangles: `vertices` position and normal, six floats a corner, as `parseGlb` gives them. */
export interface Ground {
  vertices: Float32Array;
  indices: Uint32Array;
}

/** How the units stand, as shares of the points (0..1). */
export interface Standing {
  points: number;
  /** A surface under them, at the height this game's units have over it. */
  stands: number;
  /** With a wall through them at half height. */
  inWall: number;
  /** Over open water: its surface is what lies highest under them. */
  water: number;
  /** Standing, clear of walls and not in the water; a ship: on the water, with no land over it. */
  good: number;
}

export interface FrameCheck {
  asRead: Standing;
  mirrored: Standing;
  /** `cannot tell`: too few points, or neither side clearly better. */
  says: 'right way round' | 'mirrored' | 'cannot tell';
}

export interface FrameCheckOptions {
  /** Index ranges of `indices` that are water: `[start, count]`. */
  water?: [number, number][];
  /** The units are ships: on the water is where they belong. */
  ships?: boolean;
  /** Metres from a unit's foot at which a wall through it is looked for, and how far to its sides. */
  chest?: number;
  arm?: number;
  /** Metres a grid cell; larger for wide levels. */
  cell?: number;
  /** A unit's origin lies at most so far over its feet, metres. */
  reach?: number;
  /** The points' and the level's units a metre, where they are not metres: every length here goes by it. */
  metre?: number;
}

/** Triangles or points a step goes through before it yields (`standingSteps`). */
const STEP = 1 << 15;

/** Points needed before it says anything. */
const MIN_POINTS = 50;
/** The band a unit's height over its ground is looked for in, metres. */
const BAND = 0.75;

/** The triangles by cell, seen from above. */
function* byCell(g: Ground, cell: number, wanted: Set<number>): Generator<void, Map<number, number[]>, void> {
  const out = new Map<number, number[]>();
  const { vertices: v, indices: ix } = g;
  for (let i = 0; i + 2 < ix.length; i += 3) {
    if (i % (3 * STEP) === 0) yield;
    const [a, b, c] = [ix[i] * 6, ix[i + 1] * 6, ix[i + 2] * 6];
    const x0 = Math.floor(Math.min(v[a], v[b], v[c]) / cell);
    const x1 = Math.floor(Math.max(v[a], v[b], v[c]) / cell);
    const z0 = Math.floor(Math.min(v[a + 2], v[b + 2], v[c + 2]) / cell);
    const z1 = Math.floor(Math.max(v[a + 2], v[b + 2], v[c + 2]) / cell);
    // A sheet over the whole map is put only where points are: all cells of it would be millions.
    const put = (k: number) => {
      const l = out.get(k);
      if (l) l.push(i);
      else out.set(k, [i]);
    };
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > wanted.size) {
      for (const k of wanted) {
        const [x, z] = cellOf(k);
        if (x >= x0 && x <= x1 && z >= z0 && z <= z1) put(k);
      }
    } else for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (wanted.has(keyOf(x, z))) put(keyOf(x, z));
  }
  return out;
}
const HALF = 1 << 20;
const keyOf = (x: number, z: number) => (x + HALF) * 2 * HALF + (z + HALF);
const cellOf = (k: number): [number, number] => [Math.floor(k / (2 * HALF)) - HALF, (k % (2 * HALF)) - HALF];

/** Where the vertical through (x, z) meets a triangle, NaN where it does not. */
function heightOn(v: Float32Array, a: number, b: number, c: number, x: number, z: number): number {
  const d = (v[b + 2] - v[c + 2]) * (v[a] - v[c]) + (v[c] - v[b]) * (v[a + 2] - v[c + 2]);
  if (Math.abs(d) < 1e-9) return NaN;
  const p = ((v[b + 2] - v[c + 2]) * (x - v[c]) + (v[c] - v[b]) * (z - v[c + 2])) / d;
  const q = ((v[c + 2] - v[a + 2]) * (x - v[c]) + (v[a] - v[c]) * (z - v[c + 2])) / d;
  if (p < -1e-6 || q < -1e-6 || p + q > 1 + 1e-6) return NaN;
  return p * v[a + 1] + q * v[b + 1] + (1 - p - q) * v[c + 1];
}

/** Whether the level line from (x, y, z) along one ground axis, `arm` to both sides, crosses a triangle. */
function crosses(v: Float32Array, a: number, b: number, c: number, x: number, y: number, z: number, arm: number, along: 0 | 2): boolean {
  const o = along === 0 ? 2 : 0;
  const [u, w] = along === 0 ? [z, x] : [x, z];
  // In the plane across the line: the triangle's corners as (height, other axis).
  const [ay, by, cy] = [v[a + 1] - y, v[b + 1] - y, v[c + 1] - y];
  const [ao, bo, co] = [v[a + o] - u, v[b + o] - u, v[c + o] - u];
  const [e, f, g] = [by * co - cy * bo, cy * ao - ay * co, ay * bo - by * ao];
  if (!((e >= 0 && f >= 0 && g >= 0) || (e <= 0 && f <= 0 && g <= 0))) return false;
  const s = e + f + g;
  if (Math.abs(s) < 1e-12) return false;
  return Math.abs((e * v[a + along] + f * v[b + along] + g * v[c + along]) / s - w) <= arm;
}

/** How the points stand on the level, a step at a time: `standing` for all of it at once. */
export function* standingSteps(g: Ground, points: Float32Array, opts: FrameCheckOptions = {}): Generator<void, Standing, void> {
  const m = opts.metre ?? 1;
  const o = { chest: m * (opts.chest ?? 1), arm: m * (opts.arm ?? 0.2), cell: m * (opts.cell ?? 4), reach: m * (opts.reach ?? 4), ships: opts.ships === true };
  const [band, sunk] = [BAND * m, 0.5 * m];
  const isWater = (i: number) => (opts.water ?? []).some(([s, n]) => i >= s && i < s + n);

  const n = points.length / 3;
  const wanted = new Set<number>();
  for (let i = 0; i < n; i++) wanted.add(keyOf(Math.floor(points[i * 3] / o.cell), Math.floor(points[i * 3 + 2] / o.cell)));
  const cells = yield* byCell(g, o.cell, wanted);
  const { vertices: v, indices: ix } = g;
  // Each point's height over the surface under it, NaN with none; and whether that is water.
  const over = new Float32Array(n).fill(NaN);
  const wet = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = points.subarray(i * 3, i * 3 + 3);
    if (i % 512 === 0) yield;
    let best = Infinity;
    // A ship has nothing but the sky over it: with land above, it is inside the land.
    let under = false;
    for (const t of cells.get(keyOf(Math.floor(x / o.cell), Math.floor(z / o.cell))) ?? []) {
      const h = y - heightOn(v, ix[t] * 6, ix[t + 1] * 6, ix[t + 2] * 6, x, z);
      if (o.ships && h < -sunk && !isWater(t)) under = true;
      // A foot sunk a little into its floor still stands on it.
      if (h >= -sunk && h < best) {
        best = h;
        wet[i] = isWater(t) ? 1 : 0;
      }
    }
    if (under) wet[i] = 0;
    else if (best <= o.reach) over[i] = best;
  }
  // The height most units have over their ground: the origin's, by the game.
  let foot = 0;
  let most = -1;
  for (let from = -sunk; from <= o.reach; from += 0.25 * m) {
    let k = 0;
    for (const h of over) if (h >= from && h < from + band) k++;
    if (k > most) [most, foot] = [k, from];
  }
  let [stands, inWall, water, good] = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (i % 512 === 0) yield;
    const [x, y, z] = points.subarray(i * 3, i * 3 + 3);
    const on = over[i] >= foot && over[i] < foot + band;
    const at = y - (foot + band / 2) + o.chest;
    let wall = false;
    for (const t of cells.get(keyOf(Math.floor(x / o.cell), Math.floor(z / o.cell))) ?? []) {
      const [a, b, c] = [ix[t] * 6, ix[t + 1] * 6, ix[t + 2] * 6];
      if (crosses(v, a, b, c, x, at, z, o.arm, 0) || crosses(v, a, b, c, x, at, z, o.arm, 2)) {
        wall = true;
        break;
      }
    }
    if (on) stands++;
    if (wall) inWall++;
    if (wet[i]) water++;
    if (o.ships ? wet[i] === 1 : on && !wall && !wet[i]) good++;
  }
  return { points: n, stands: stands / n, inWall: inWall / n, water: water / n, good: good / n };
}

function standing(g: Ground, points: Float32Array, opts: FrameCheckOptions): Standing {
  const steps = standingSteps(g, points, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The points (x, y, z of each, viewer world) on the level as they are, and with their z the other way. */
export function frameCheck(g: Ground, points: Float32Array, opts: FrameCheckOptions = {}): FrameCheck {
  let [z0, z1] = [Infinity, -Infinity];
  for (let i = 2; i < g.vertices.length; i += 6) {
    z0 = Math.min(z0, g.vertices[i]);
    z1 = Math.max(z1, g.vertices[i]);
  }
  const about = (c: number) => points.map((p, i) => (i % 3 === 2 ? c - p : p));
  const asRead = standing(g, points, opts);
  const others = [0, z0 + z1].map((c) => standing(g, about(c), opts));
  const mirrored = others[0].good >= others[1].good ? others[0] : others[1];
  const [a, b] = [asRead.good, mirrored.good];
  // Clearly better, or, where most of a map is fit to be on anyway (ships on the sea), clearly fewer out of place.
  const [out, more] = [1 - Math.max(a, b), 1 - Math.min(a, b)];
  const clear = asRead.points >= MIN_POINTS && Math.max(a, b) >= 0.2 && (Math.abs(a - b) >= 0.1 * Math.max(a, b) + 0.02 || (more >= 0.01 && more >= 3 * out && asRead.points * (more - out) >= 30));
  return { asRead, mirrored, says: !clear ? 'cannot tell' : a > b ? 'right way round' : 'mirrored' };
}
