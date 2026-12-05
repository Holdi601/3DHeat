/**
 * Routes on the ground: a ground unit's route between two of its waypoints,
 * found over the level's own surface rather than through it - up slopes no
 * steeper than the unit climbs, round buildings, rocks and walls, off water
 * (on it, for a ship), through a tunnel where the level has one. Air units
 * keep their straight 3D lines.
 *
 * The level is asked through a `GroundProbe` the engine registers: the surface
 * under a point (and whether it is water, and on the nav mesh where the level
 * has one), and whether anything solid lies along a segment. Everything here
 * is plain arithmetic over those answers, so it is tested with a made-up level.
 *
 * A leg is tried straight first (most are passable); otherwise an A* search
 * over a grid of cells round the two ends finds a way, each step checked as a
 * unit would drive it: the ground ahead looked for from just above the
 * unit's own height (so the floor of a tunnel or the deck of a bridge is what
 * it finds, not the hill or river around it), the rise within the unit's
 * slope, nothing solid in the way at knee and roof height. The cells found are
 * pulled straight where the ground lets them, sampled on the surface every
 * couple of metres and thinned to what changes the line: the leg as stored on
 * the arrow (`PlanArrow.legs`), so everyone in a session drives the same way.
 */

import { CATALOG } from '../figures/catalog';
import type { PlanArrow, Vec3 } from './plan';

/** The surface under a point: its height, and what it is. */
export interface ProbeHit {
  y: number;
  water: boolean;
  /** On the level's navigation mesh; absent when the level has none. */
  nav?: boolean;
}

/** The level's surface, as the router asks it (the engine's, `Inspector.groundProbe`). */
export interface GroundProbe {
  /** Whether the surface can be asked yet (a large level's index is built over a few frames). */
  ready(): boolean;
  /** The first surface below (x, y, z) within `reach`, or null. */
  down(x: number, y: number, z: number, reach: number): ProbeHit | null;
  /** Whether anything solid (not water) lies on the segment from a to b. */
  hits(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean;
  /** Whether the level has water surfaces, and a navigation mesh. */
  hasWater(): boolean;
  hasNav(): boolean;
}

let probe: GroundProbe | null = null;
let probeStamp = 0;
/** The engine registers the level's surface; null without a level the router can use (a flat map image). */
export function setGroundProbe(p: GroundProbe | null): void {
  probe = p;
  probeStamp++;
}
export function groundProbe(): GroundProbe | null {
  return probe;
}
/** Changes with the probe: what draped lines are cached by. */
export function groundProbeStamp(): number {
  return probeStamp;
}

/** How a unit gets over the ground, metres. */
export interface Mover {
  kind: 'foot' | 'wheels' | 'tracks' | 'ship';
  /** Steepest rise over run it climbs. */
  slope: number;
  /** Highest step it gets up (a kerb, a low wall). */
  step: number;
  /** How tall it is: what must pass under a bridge or through a tunnel. */
  height: number;
  /** Half its width. */
  radius: number;
  /** Water: never, crossed (swum, at a cost), crossed as ground (amphibious), or only (a ship). */
  water: 'no' | 'swim' | 'yes' | 'only';
}

const WHEELED = new Set(['truck', 'scout-car', 'apc-wheeled', 'mrap', 'jeep', 'civilian-car', 'bus', 'tractor', 'rail', 'drone-ground', 'mobile-spawn']);
const AMPHIBIOUS = /amphib|hovercraft|\bbmp|\bbtr|brdm|\baav|\blvt|pt-?76|\bbmd/i;

/**
 * How a figure moves over the ground, or null when it does not drive on it
 * (aircraft, helicopters, markers): those keep straight lines. `size` is the
 * figure's own size in metres where known.
 */
export function moverOf(kind: string, size?: { width: number; height: number } | null): Mover | null {
  const e = CATALOG[kind];
  if (!e) return null;
  const w = size && size.width > 0 ? size.width / 2 : null;
  const h = size && size.height > 0 ? size.height : null;
  if (e.domain === 'person') return { kind: 'foot', slope: 0.9, step: 0.5, height: Math.min(1.9, h ?? 1.8), radius: 0.4, water: 'swim' };
  if (e.domain === 'sea') return { kind: 'ship', slope: 0.05, step: 0.6, height: 2, radius: Math.min(15, w ?? 4), water: 'only' };
  if (e.domain !== 'ground') return null;
  const amphibious = e.cls === 'amphibious' || e.cls === 'hovercraft' || AMPHIBIOUS.test(kind);
  const wheels = WHEELED.has(e.cls);
  return {
    kind: wheels ? 'wheels' : 'tracks',
    // About 24 degrees on wheels, 31 on tracks.
    slope: wheels ? 0.45 : 0.6,
    step: wheels ? 0.35 : 0.8,
    height: Math.min(4, Math.max(1.5, h ?? 2.5)),
    radius: Math.min(3, Math.max(0.8, w ?? 1.6)),
    water: amphibious ? 'yes' : 'no',
  };
}

/** Half the stretch a ground vehicle's tilt is taken over (about half its length), plan units; 0 for what stays upright (people, ships). */
export function bodySpan(kind: string, upm: number): number {
  const m = moverOf(kind);
  return m && (m.kind === 'tracks' || m.kind === 'wheels') ? 2.5 * upm : 0;
}

/** What a leg search reports: the leg's points on the surface (its ends the waypoints), and whether it got to its end. */
export interface Leg {
  points: Vec3[];
  reached: boolean;
  /** The unit could not move from its start at all (it stands in something): the leg is the straight line. */
  stuck?: boolean;
}

/** Progress of a search, for the board's "finding a way" line. */
export interface RouteProgress {
  leg: number;
  legs: number;
}

/** Tuning, plan units are scaled from these metres. */
const SAMPLE_M = 2;
const KNEE_M = 0.3;
const SIMPLIFY_M = 0.2;
/** A* cells past which a search gives up and takes the nearest place it reached. */
const MAX_NODES = 60_000;
/** Cells a side, at most: a long leg gets coarser cells. */
const MAX_SIDE = 320;

interface Ctx {
  probe: GroundProbe;
  m: Mover;
  upm: number;
  nav: boolean;
  water: boolean;
  risk: RiskArea[];
}

/** An area a route keeps out of where it can (expected contact): its middle, radius, and how much more a metre in it costs. */
export interface RiskArea {
  x: number;
  z: number;
  r: number;
  weight: number;
}

/** What a metre at (x, z) costs over the usual for the risk there. */
function riskAt(risk: RiskArea[], x: number, z: number): number {
  let k = 0;
  for (const a of risk) if ((x - a.x) ** 2 + (z - a.z) ** 2 < a.r * a.r) k += a.weight;
  return k;
}

/** The ground at (x, z) for a unit standing at height `from`: what it would drive onto there, or null. */
function groundAhead(c: Ctx, x: number, z: number, from: number, run: number): ProbeHit | null {
  const climb = (run * c.m.slope + c.m.step * c.upm) * 1.02;
  const h = c.probe.down(x, from + climb, z, climb * 2 + c.upm * 0.05);
  if (!h) return null;
  if (c.water) {
    if (c.m.water === 'only' && !h.water) return null;
    if (c.m.water === 'no' && h.water) return null;
  } else if (c.m.water === 'only') return null;
  if (c.nav && c.m.kind === 'foot' && h.nav === false) return null;
  // Room to stand there: nothing solid just over it. A surface under another - a second, lower layer of ground
  // under the terrain, a floor inside a rock - is not one a unit can get onto (a tunnel or a bridge has the room).
  if (!h.water && c.probe.hits(x, h.y + 0.05 * c.upm, z, x, h.y + c.m.height * c.upm, z)) return null;
  return h;
}

/**
 * Where a unit stands at (x, z) near height y: the surface under it with room
 * over it - looked for from a little above, then higher, so a figure put down
 * a little under the ground (or on a second layer under it) stands on top.
 */
function standAt(c: Ctx, x: number, y: number, z: number): ProbeHit | null {
  const h = c.m.height * c.upm;
  for (const up of [1, 2, 4, 8]) {
    const from = y + h * up;
    const hit = c.probe.down(x, from, z, from - (y - 3 * h));
    if (hit && (hit.water || !c.probe.hits(x, hit.y + 0.05 * c.upm, z, x, hit.y + h, z))) return hit;
  }
  return c.probe.down(x, y + h, z, 4 * h);
}

/** Whether a unit gets from p (on the ground) to q (on the ground) in one short move: nothing in the way at knee or roof height. */
function clear(c: Ctx, p: Vec3, q: Vec3): boolean {
  const knee = c.m.kind === 'ship' ? c.upm : (c.m.step + KNEE_M) * c.upm;
  if (c.probe.hits(p.x, p.y + knee, p.z, q.x, q.y + knee, q.z)) return false;
  const top = c.m.height * 0.9 * c.upm;
  return top <= knee || !c.probe.hits(p.x, p.y + top, p.z, q.x, q.y + top, q.z);
}

/**
 * The straight way from p (on the ground) to (x, z), sampled on the surface:
 * every point after p, or null when the unit cannot drive it (too steep, a
 * drop, water, something in the way).
 */
function walk(c: Ctx, p: Vec3, x: number, z: number): Vec3[] | null {
  const dist = Math.hypot(x - p.x, z - p.z);
  const n = Math.max(1, Math.ceil(dist / (SAMPLE_M * c.upm)));
  const run = dist / n;
  const out: Vec3[] = [];
  let cur = p;
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const qx = p.x + (x - p.x) * t;
    const qz = p.z + (z - p.z) * t;
    const h = groundAhead(c, qx, qz, cur.y, run);
    if (!h) return null;
    const q = { x: qx, y: h.y, z: qz };
    if (!clear(c, cur, q)) return null;
    out.push(q);
    cur = q;
  }
  return out;
}

/** A min-heap of node ids by their f. */
class Heap {
  private ids: number[] = [];
  constructor(private readonly f: Float64Array | number[]) {}
  get size(): number {
    return this.ids.length;
  }
  push(id: number): void {
    const a = this.ids;
    a.push(id);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.f[a[p]] <= this.f[a[i]]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): number {
    const a = this.ids;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.f[a[l]] < this.f[a[m]]) m = l;
        if (r < a.length && this.f[a[r]] < this.f[a[m]]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/**
 * One leg from a to b for a unit: a generator that yields while it works (so
 * the board stays smooth) and returns the leg. Without a way to b it ends at
 * the nearest place it got to (`reached` false).
 */
export function* findLeg(probe: GroundProbe, m: Mover, upm: number, a: Vec3, b: Vec3, risk: RiskArea[] = []): Generator<void, Leg, void> {
  const c: Ctx = { probe, m, upm, nav: probe.hasNav(), water: probe.hasWater(), risk };
  // The start on the ground under it (a figure stands on it); the end looked for from above the unit's own height there.
  const sa = standAt(c, a.x, a.y, a.z);
  const start: Vec3 = { x: a.x, y: sa?.y ?? a.y, z: a.z };
  const sb = standAt(c, b.x, b.y, b.z);
  const goalY = sb?.y ?? b.y;
  // The straight way, unless it runs through an area to keep out of.
  const straight = walk(c, start, b.x, b.z);
  const risky = risk.length > 0 && !!straight && straight.some((p) => riskAt(risk, p.x, p.z) > 0);
  if (straight && !risky && Math.abs(straight[straight.length - 1].y - goalY) < m.height * upm) return { points: simplify([start, ...straight], SIMPLIFY_M * upm), reached: true };
  yield;

  // The search grid: round both ends, wider for a longer leg, its cells no finer than the unit and no more than MAX_SIDE a side.
  const dist = Math.hypot(b.x - a.x, b.z - a.z);
  const margin = Math.max(60 * upm, dist * 0.4);
  const x0 = Math.min(a.x, b.x) - margin;
  const z0 = Math.min(a.z, b.z) - margin;
  const w = Math.abs(b.x - a.x) + margin * 2;
  const d = Math.abs(b.z - a.z) + margin * 2;
  const cell = Math.max(m.radius * 1.4 * upm, SAMPLE_M * upm, Math.max(w, d) / MAX_SIDE);
  const nx = Math.ceil(w / cell) + 1;
  const nz = Math.ceil(d / cell) + 1;
  const ci = (x: number) => Math.max(0, Math.min(nx - 1, Math.round((x - x0) / cell)));
  const cj = (z: number) => Math.max(0, Math.min(nz - 1, Math.round((z - z0) / cell)));
  const gi = ci(b.x);
  const gj = cj(b.z);

  // Nodes: a cell at a height (a bridge's deck and the river under it are two).
  const band = Math.max(2.5 * upm, m.height * upm);
  const keyOf = (i: number, j: number, y: number) => (j * nx + i) * 64 + (((Math.floor(y / band) % 64) + 64) % 64);
  const byKey = new Map<number, number>();
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const g: number[] = [];
  const f: number[] = [];
  const parent: number[] = [];
  const closed: boolean[] = [];
  const heap = new Heap(f);
  const h = (x: number, z: number) => Math.hypot(b.x - x, b.z - z);
  const add = (x: number, y: number, z: number, i: number, j: number, cost: number, from: number): void => {
    const k = keyOf(i, j, y);
    const id = byKey.get(k);
    if (id !== undefined) {
      if (closed[id] || cost >= g[id]) return;
      g[id] = cost;
      f[id] = cost + h(x, z) * 1.25;
      parent[id] = from;
      xs[id] = x;
      ys[id] = y;
      zs[id] = z;
      heap.push(id);
      return;
    }
    const n = xs.length;
    byKey.set(k, n);
    xs.push(x);
    ys.push(y);
    zs.push(z);
    g.push(cost);
    f.push(cost + h(x, z) * 1.25);
    parent.push(from);
    closed.push(false);
    heap.push(n);
  };
  add(start.x, start.y, start.z, ci(start.x), cj(start.z), 0, -1);
  // A unit standing half in something (a wall's corner, a wreck) may leave it the first step: nothing else lets it out.
  const free = (p: Vec3) =>
    DIRS.some(([di, dj]) => {
      const qx = x0 + (ci(p.x) + di) * cell;
      const qz = z0 + (cj(p.z) + dj) * cell;
      const gh = groundAhead(c, qx, qz, p.y, Math.hypot(qx - p.x, qz - p.z));
      return !!gh && clear(c, p, { x: qx, y: gh.y, z: qz });
    });
  const escape = !free(start);
  let best = 0;
  let bestH = h(start.x, start.z);
  let goal = -1;
  let expanded = 0;
  while (heap.size) {
    const id = heap.pop();
    if (closed[id]) continue;
    closed[id] = true;
    const px = xs[id];
    const py = ys[id];
    const pz = zs[id];
    const hh = h(px, pz);
    if (hh < bestH) {
      bestH = hh;
      best = id;
    }
    const i = ci(px);
    const j = cj(pz);
    if (Math.abs(i - gi) <= 1 && Math.abs(j - gj) <= 1 && Math.abs(py - goalY) < m.height * upm * 1.5) {
      const tail = walk(c, { x: px, y: py, z: pz }, b.x, b.z);
      if (tail) {
        goal = id;
        break;
      }
    }
    if (++expanded > MAX_NODES) break;
    if (expanded % 1500 === 0) yield;
    const p = { x: px, y: py, z: pz };
    for (const [di, dj] of DIRS) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
      const qx = x0 + ni * cell;
      const qz = z0 + nj * cell;
      const run = Math.hypot(qx - px, qz - pz);
      const gh = groundAhead(c, qx, qz, py, run);
      if (!gh) continue;
      const q = { x: qx, y: gh.y, z: qz };
      if (!clear(c, p, q) && !(escape && id === 0)) continue;
      const rise = Math.abs(q.y - py) / Math.max(1e-9, run);
      // Steeper ground costs more, and water to a swimmer a lot more: the search keeps to easy ground where it can.
      const k = 1 + 0.8 * (rise / m.slope) ** 2 + (gh.water && m.water === 'swim' ? 3 : 0) + (risk.length ? riskAt(risk, qx, qz) : 0);
      add(qx, q.y, qz, ni, nj, g[id] + Math.hypot(run, q.y - py) * k, id);
    }
  }
  const reached = goal >= 0;
  const endId = reached ? goal : best;
  const cells: Vec3[] = [];
  for (let n = endId; n >= 0; n = parent[n]) cells.push({ x: xs[n], y: ys[n], z: zs[n] });
  cells.reverse();
  if (cells.length < 2 && !reached) return { points: simplify(drape([start, { x: b.x, y: goalY, z: b.z }], SAMPLE_M * upm, upm, probe), SIMPLIFY_M * upm), reached: true, stuck: true };
  cells[0] = start;
  if (reached) cells.push({ x: b.x, y: goalY, z: b.z });
  yield;
  const pts = yield* pull(c, cells);
  return { points: simplify(pts, SIMPLIFY_M * upm), reached };
}

/**
 * The cells of a search pulled straight: from each corner, on to the furthest
 * cell still driven to in a straight line, then that line sampled on the
 * surface. The cells themselves are a way that works, so a corner is never
 * worse than them.
 */
function* pull(c: Ctx, cells: Vec3[]): Generator<void, Vec3[], void> {
  const out: Vec3[] = [cells[0]];
  let i = 0;
  let checks = 0;
  while (i < cells.length - 1) {
    let j = i + 1;
    let way: Vec3[] | null = null;
    // Forward while the straight line holds; a few failures in a row end it (a corner was passed).
    let misses = 0;
    for (let k = i + 1; k < cells.length && misses < 4; k++) {
      const w = walk(c, out[out.length - 1], cells[k].x, cells[k].z);
      if (++checks % 40 === 0) yield;
      if (w && Math.abs(w[w.length - 1].y - cells[k].y) < c.m.height * c.upm) {
        j = k;
        way = w;
        misses = 0;
      } else misses++;
    }
    if (!way) {
      // The cells' own step (checked by the search) - its surface as the search found it.
      way = [cells[i + 1]];
      j = i + 1;
    }
    out.push(...way);
    i = j;
  }
  return out;
}

/** A polyline with the points that change it less than `tol` left out (Douglas-Peucker, in 3D); its ends kept. */
export function simplify(points: Vec3[], tol: number): Vec3[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = points[s];
    const b = points[e];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    let far = -1;
    let farD = tol;
    for (let k = s + 1; k < e; k++) {
      const p = points[k];
      let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = a.x + dx * t - p.x;
      const ey = a.y + dy * t - p.y;
      const ez = a.z + dz * t - p.z;
      const dd = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (dd > farD) {
        farD = dd;
        far = k;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([s, far], [far, e]);
    }
  }
  const out: Vec3[] = [];
  for (let k = 0; k < points.length; k++) if (keep[k]) out.push({ x: round(points[k].x), y: round(points[k].y), z: round(points[k].z) });
  return out;
}

/** Centimetres in the stored legs: shorter files, and the same on every machine. */
const round = (v: number) => Math.round(v * 100) / 100;

/** Whether a stored leg still belongs to its waypoints (moved since it was found: it does not). */
export function legFits(leg: Vec3[] | null | undefined, a: Vec3, b: Vec3): leg is Vec3[] {
  if (!leg || leg.length < 2) return false;
  const s = leg[0];
  const e = leg[leg.length - 1];
  const tol = 0.05 + 1e-4 * (Math.abs(a.x) + Math.abs(a.z));
  return Math.abs(s.x - a.x) <= tol && Math.abs(s.z - a.z) <= tol && Math.abs(e.x - b.x) <= tol && Math.abs(e.z - b.z) <= tol;
}

/** A route's stored legs, each one still fitting its waypoints or null. */
export function fittingLegs(a: PlanArrow): (Vec3[] | null)[] | null {
  if (!a.legs || a.straight) return null;
  const out: (Vec3[] | null)[] = [];
  let any = false;
  for (let i = 0; i + 1 < a.points.length; i++) {
    const l = a.legs[i];
    const ok = legFits(l, a.points[i], a.points[i + 1]);
    out.push(ok ? l : null);
    any ||= ok;
  }
  return any ? out : null;
}

/** Whether every leg of a route is found and fits. */
export function legsComplete(a: PlanArrow): boolean {
  const l = fittingLegs(a);
  return !!l && l.length === a.points.length - 1 && l.every(Boolean);
}

/**
 * A whole route's legs for a unit: each leg in turn from where the last one
 * ended. A waypoint it cannot get to moves to the nearest place it can (the
 * returned `points`). Yields progress while it works.
 */
export function* routeLegs(probe: GroundProbe, m: Mover, upm: number, points: Vec3[], risk: RiskArea[] = []): Generator<RouteProgress, { points: Vec3[]; legs: Vec3[][]; short: boolean }, void> {
  const pts = points.map((p) => ({ ...p }));
  const legs: Vec3[][] = [];
  let short = false;
  for (let i = 0; i + 1 < pts.length; i++) {
    yield { leg: i, legs: pts.length - 1 };
    const gen = findLeg(probe, m, upm, pts[i], pts[i + 1], risk);
    let r = gen.next();
    while (!r.done) {
      yield { leg: i, legs: pts.length - 1 };
      r = gen.next();
    }
    const leg = r.value;
    if (leg.stuck) short = true;
    if (!leg.reached) {
      short = true;
      const end = leg.points[leg.points.length - 1];
      pts[i + 1] = { x: round(end.x), y: round(end.y), z: round(end.z) };
      leg.points[leg.points.length - 1] = { ...pts[i + 1] };
    } else {
      // The waypoint exactly where it was clicked (its height on the surface found).
      leg.points[leg.points.length - 1] = { x: pts[i + 1].x, y: leg.points[leg.points.length - 1].y, z: pts[i + 1].z };
    }
    leg.points[0] = { x: pts[i].x, y: leg.points[0].y, z: pts[i].z };
    legs.push(leg.points);
  }
  return { points: pts, legs, short };
}

/** Distance along a polyline (3D) to each of its points. */
function cumulative(pts: Vec3[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z));
  return out;
}

const cumCache = new WeakMap<Vec3[], number[]>();
function cum(pts: Vec3[]): number[] {
  let c = cumCache.get(pts);
  if (!c) cumCache.set(pts, (c = cumulative(pts)));
  return c;
}

/** The point `s` along a polyline (clamped to it). */
export function pointAlong(pts: Vec3[], s: number): Vec3 {
  const c = cum(pts);
  const total = c[c.length - 1];
  if (pts.length === 1 || total <= 0) return { ...pts[0] };
  const want = Math.max(0, Math.min(total, s));
  let lo = 0;
  let hi = c.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c[mid] <= want) lo = mid;
    else hi = mid;
  }
  const seg = c[hi] - c[lo];
  const t = seg > 0 ? (want - c[lo]) / seg : 0;
  const a = pts[lo];
  const b = pts[hi];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

/** A polyline's length (3D). */
export function lineLength(pts: Vec3[]): number {
  const c = cum(pts);
  return c[c.length - 1];
}

/**
 * Where a unit is a share `u` along a leg, and how it sits there: heading
 * (box yaw) and nose-up pitch over a stretch about its own length, so it
 * turns and tilts smoothly rather than at each sampled point.
 */
export function poseAlong(pts: Vec3[], u: number, span: number): { p: Vec3; yaw: number; pitch: number } {
  const total = lineLength(pts);
  const s = Math.max(0, Math.min(1, u)) * total;
  const p = pointAlong(pts, s);
  const d = Math.max(1e-6, Math.min(span, total / 2));
  const a = pointAlong(pts, s - d);
  const b = pointAlong(pts, s + d);
  const flat = Math.hypot(b.x - a.x, b.z - a.z);
  const yaw = flat > 1e-9 ? Math.atan2(b.x - a.x, -(b.z - a.z)) : Math.atan2(pts[pts.length - 1].x - pts[0].x, -(pts[pts.length - 1].z - pts[0].z));
  return { p, yaw, pitch: flat > 1e-9 ? Math.atan2(b.y - a.y, flat) : 0 };
}

/**
 * A straight line laid on the surface: sampled every `step` and each sample's
 * height the surface's there, looked for near the line's own height (so it
 * runs over a hill, along a bridge, through a tunnel it was drawn through).
 * Without a probe the line as it is.
 */
export function drape(points: Vec3[], step: number, upm: number, p: GroundProbe | null = probe): Vec3[] {
  if (!p || points.length < 2) return points;
  const out: Vec3[] = [];
  const near = 6 * upm;
  let last = points[0].y;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const n = Math.max(1, Math.min(400, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step)));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const line = a.y + (b.y - a.y) * t;
      // From a little above the line, or the last sample, whichever is higher: a rise is followed up.
      const from = Math.max(line, last) + near;
      // Nothing there (a cliff ahead): the topmost surface instead.
      const h = p.down(x, from, z, near * 4) ?? p.down(x, from + 2000 * upm, z, 4000 * upm);
      const y = h ? h.y : line;
      last = y;
      out.push({ x, y, z });
    }
  }
  return out;
}
