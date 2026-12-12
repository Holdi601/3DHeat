/**
 * Times over a movement map (`format.ts`): the seconds a player needs from one
 * or more spots to every other along the ways the map allows, the spot under a
 * point, the way taken, and what players were seen to take. Plain arithmetic
 * over the map, the same as the CS2 tool's (heat3d_cs2/movemap.py `route`,
 * `edge_seconds`, `nearest_spot`): the parity fixture holds both to the same
 * numbers.
 */

import {
  CJUMP,
  CLIMB,
  CROUCH,
  DIRS,
  DROP,
  HURT,
  JUMP,
  LADDER,
  NONE16,
  type MoveMap,
} from "./format";

/** How a player moves: run speed (units a second), crouch share, ground acceleration, what a jump or a fall costs. */
export interface MoveProfile {
  speed: number;
  crouchShare: number;
  /** Units a second per second (CS2: sv_accelerate 5.5 x the speed). */
  accel: number;
  jumpCost: number;
  cjumpCost: number;
  dropCost: number;
  hurtCost: number;
  gravity: number;
  /** On a ladder: units a second (never faster than the run speed), and getting on and off it. */
  ladderSpeed: number;
  ladderCost: number;
}

/** CS2's movement at a run speed: crouch at 0.34 of it, sv_accelerate 5.5, gravity 800. */
export function cs2Profile(speed = 250): MoveProfile {
  return {
    speed,
    crouchShare: 0.34,
    accel: 5.5 * speed,
    jumpCost: 0.25,
    cjumpCost: 0.35,
    dropCost: 0.1,
    hurtCost: 0.3,
    gravity: 800,
    ladderSpeed: 200,
    ladderCost: 0.3,
  };
}

/** Seconds one link takes at a profile's speed. */
export function edgeSeconds(
  length: number,
  dy: number,
  kind: number,
  p: MoveProfile,
): number {
  if (kind === CROUCH) return length / (p.speed * p.crouchShare);
  const t = length / p.speed;
  if (kind === JUMP) return t + p.jumpCost;
  if (kind === CJUMP) return t + p.cjumpCost;
  if (kind === CLIMB) return t + 2 * p.cjumpCost;
  if (kind === LADDER)
    return t + Math.abs(dy) / Math.min(p.ladderSpeed, p.speed) + p.ladderCost;
  if (kind === DROP || kind === HURT) {
    const fall = Math.sqrt((2 * Math.max(0, -dy)) / p.gravity);
    return Math.max(t, fall) + (kind === HURT ? p.hurtCost : p.dropCost);
  }
  return t;
}

/** What getting up to speed from standing costs against running at full speed from the start. */
export function startSeconds(p: MoveProfile): number {
  return p.speed / (2 * p.accel);
}

export function spotX(m: MoveMap, s: number): number {
  return m.x0 + ((m.colOf[s] % m.nx) + 0.5) * m.cell;
}
export function spotZ(m: MoveMap, s: number): number {
  return m.z0 + (Math.floor(m.colOf[s] / m.nx) + 0.5) * m.cell;
}

/** The spot nearest a point (level frame), the floor at or just below it first; -1 when none is within `reach`. */
export function nearestSpot(
  m: MoveMap,
  x: number,
  y: number,
  z: number,
  reach = 128,
): number {
  const i = Math.floor((x - m.x0) / m.cell);
  const j = Math.floor((z - m.z0) / m.cell);
  const rr = Math.ceil(reach / m.cell);
  let best = -1;
  let bd = Infinity;
  for (let dj = -rr; dj <= rr; dj++)
    for (let di = -rr; di <= rr; di++) {
      const ci = i + di;
      const cj = j + dj;
      if (ci < 0 || ci >= m.nx || cj < 0 || cj >= m.nz) continue;
      const c = cj * m.nx + ci;
      const cx = m.x0 + (ci + 0.5) * m.cell;
      const cz = m.z0 + (cj + 0.5) * m.cell;
      for (let s = m.colStart[c]; s < m.colStart[c + 1]; s++) {
        const dy = y - m.y[s];
        const d =
          Math.hypot(cx - x, cz - z) +
          (dy < -8 ? Math.abs(dy) * 3 : Math.abs(dy) * 0.5);
        if (d < bd) {
          best = s;
          bd = d;
        }
      }
    }
  return bd <= reach * 1.5 ? best : -1;
}

/** Seconds from the nearest source to every spot (Infinity: not reached), and each spot's previous spot on the way. */
export interface MoveField {
  t: Float64Array;
  prev: Int32Array;
  sources: number[];
  profile: MoveProfile;
  /** The largest finite time. */
  tMax: number;
}

/** A binary min-heap of (time, spot). */
class Heap {
  private t = new Float64Array(1024);
  private s = new Int32Array(1024);
  size = 0;
  push(t: number, s: number): void {
    if (this.size === this.t.length) {
      const t2 = new Float64Array(this.size * 2);
      const s2 = new Int32Array(this.size * 2);
      t2.set(this.t);
      s2.set(this.s);
      this.t = t2;
      this.s = s2;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.t[p] <= t) break;
      this.t[i] = this.t[p];
      this.s[i] = this.s[p];
      i = p;
    }
    this.t[i] = t;
    this.s[i] = s;
  }
  /** Pops the least; its time in `top`. */
  top = 0;
  pop(): number {
    const out = this.s[0];
    this.top = this.t[0];
    const t = this.t[--this.size];
    const s = this.s[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.t[c + 1] < this.t[c]) c++;
      if (this.t[c] >= t) break;
      this.t[i] = this.t[c];
      this.s[i] = this.s[c];
      i = c;
    }
    this.t[i] = t;
    this.s[i] = s;
    return out;
  }
}

/** Every spot's time from `sources` (standing still at the start), up to `limit` seconds. */
export function route(
  m: MoveMap,
  sources: number[],
  p: MoveProfile,
  limit = Infinity,
): MoveField {
  const n = m.y.length;
  const t = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const heap = new Heap();
  const s0 = startSeconds(p);
  for (const s of sources)
    if (s >= 0 && s < n && t[s] > s0) {
      t[s] = s0;
      heap.push(s0, s);
    }
  const lens = DIRS.map(([dx, dz]) => m.cell * Math.hypot(dx, dz));
  // Links beyond the neighbours, by their start.
  const exStart = new Uint32Array(n + 1);
  for (let e = 0; e < m.exFrom.length; e++) exStart[m.exFrom[e] + 1]++;
  for (let i = 0; i < n; i++) exStart[i + 1] += exStart[i];
  const exOrder = new Uint32Array(m.exFrom.length);
  const fill = exStart.slice(0, n);
  for (let e = 0; e < m.exFrom.length; e++) exOrder[fill[m.exFrom[e]]++] = e;
  const nx = m.nx;
  let tMax = 0;
  while (heap.size) {
    const a = heap.pop();
    const ta = heap.top;
    if (ta > t[a] || ta > limit) continue;
    if (ta > tMax) tMax = ta;
    const c = m.colOf[a];
    const ci = c % nx;
    const cj = (c - ci) / nx;
    const ya = m.y[a];
    for (let d = 0; d < 8; d++) {
      const byte = m.links[a * 8 + d];
      if (!byte) continue;
      const b =
        m.colStart[(cj + DIRS[d][1]) * nx + ci + DIRS[d][0]] + (byte & 15);
      const tb = ta + edgeSeconds(lens[d], m.y[b] - ya, byte >> 4, p);
      if (tb < t[b]) {
        t[b] = tb;
        prev[b] = a;
        heap.push(tb, b);
      }
    }
    for (let k = exStart[a]; k < exStart[a + 1]; k++) {
      const e = exOrder[k];
      const b = m.exTo[e];
      const cb = m.colOf[b];
      const length =
        m.cell * Math.hypot((cb % nx) - ci, Math.floor(cb / nx) - cj);
      const tb = ta + edgeSeconds(length, m.y[b] - ya, m.exKind[e], p);
      if (tb < t[b]) {
        t[b] = tb;
        prev[b] = a;
        heap.push(tb, b);
      }
    }
  }
  return { t, prev, sources: [...sources], profile: p, tMax };
}

/** The way to a spot, source first; empty when it is not reached. */
export function pathTo(f: MoveField, s: number): number[] {
  if (s < 0 || !Number.isFinite(f.t[s])) return [];
  const out: number[] = [];
  for (let k = s; k >= 0 && out.length <= f.t.length; k = f.prev[k])
    out.push(k);
  return out.reverse();
}

/** The observation square a spot lies in: its index in the observed arrays, or -1. */
export function obsIndex(m: MoveMap, s: number): number {
  const o = m.obs;
  if (!o || s < 0) return -1;
  const key =
    Math.floor((spotZ(m, s) - m.z0) / o.cell) * o.ncx +
    Math.floor((spotX(m, s) - m.x0) / o.cell);
  return findObs(o.keys, o.bands, key, Math.floor(m.y[s] / o.band));
}

function findObs(
  keys: Uint32Array,
  bands: Int16Array,
  key: number,
  band: number,
): number {
  let lo = 0;
  let hi = keys.length;
  const want = key * 65536 + band + 32768;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] * 65536 + bands[mid] + 32768 < want) lo = mid + 1;
    else hi = mid;
  }
  return lo < keys.length && keys[lo] === key && bands[lo] === band ? lo : -1;
}

export interface Seen {
  /** Seconds, null where too few were seen for it. */
  fastest: number | null;
  median: number | null;
  /** Player-rounds that reached it (or made the transit). */
  n: number;
  /** Fastest and median as stored, whatever n (for tests and tooltips). */
  rawFastest: number | null;
  rawMedian: number | null;
}

function seen(m: MoveMap, fastest: number, median: number, n: number): Seen {
  const f = fastest === NONE16 ? null : fastest / 100;
  const md = median === NONE16 ? null : median / 100;
  return {
    fastest: n >= m.head.minFastest ? f : null,
    median: n >= m.head.minMedian ? md : null,
    n,
    rawFastest: f,
    rawMedian: md,
  };
}

/**
 * When players of a side (`origin`) carrying a class of gun first reached a spot after the round started: the
 * spot's own square, else the best-seen square around it at its height. Null without observed data.
 */
export function seenFromStart(
  m: MoveMap,
  s: number,
  origin: number,
  cls: number,
): Seen | null {
  const o = m.obs;
  if (!o || s < 0 || origin < 0 || cls < 0) return null;
  const m3 = o.keys.length;
  const at = (i: number) => (origin * o.classes.length + cls) * m3 + i;
  let i = obsIndex(m, s);
  if (i < 0 || o.count[at(i)] === 0) {
    const cx = Math.floor((spotX(m, s) - m.x0) / o.cell);
    const cz = Math.floor((spotZ(m, s) - m.z0) / o.cell);
    const band = Math.floor(m.y[s] / o.band);
    let best = -1;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const k = findObs(o.keys, o.bands, (cz + dz) * o.ncx + cx + dx, band);
        if (k >= 0 && o.count[at(k)] > (best >= 0 ? o.count[at(best)] : 0))
          best = k;
      }
    i = best;
  }
  if (i < 0)
    return {
      fastest: null,
      median: null,
      n: 0,
      rawFastest: null,
      rawMedian: null,
    };
  return seen(m, o.fastest[at(i)], o.median[at(i)], o.count[at(i)]);
}

/** The call-out place a spot lies in (from the demos), or -1. */
export function placeOf(m: MoveMap, s: number): number {
  const i = obsIndex(m, s);
  if (i < 0 || !m.obs) return -1;
  const p = m.obs.place[i];
  return p === 255 ? -1 : p;
}

/** From leaving one call-out place to entering another, as players carrying a class of gun did it. */
export function seenBetween(
  m: MoveMap,
  a: number,
  b: number,
  cls: number,
): Seen | null {
  if (!m.obs || a < 0 || b < 0 || a === b) return null;
  const tr = m.obs.transits.find(
    (x) => x.a === a && x.b === b && x.cls === cls,
  );
  if (!tr)
    return {
      fastest: null,
      median: null,
      n: 0,
      rawFastest: null,
      rawMedian: null,
    };
  return seen(
    m,
    Math.round(tr.fastest * 100),
    Math.round(tr.median * 100),
    tr.n,
  );
}
