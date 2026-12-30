/**
 * The rooms of a level: the floor inside the building, a cell at a time from where people stood and from both sides
 * of its doors, up to what blocks a standing person's view, parted at the doorways. An opening nobody walked through
 * is found where the floor narrows under a lintel. Pure; heights in metres above the floor.
 */

import type { Sight } from './sight';
import type { Door, Track, V3 } from './types';

/** Side of a cell, m. */
export const CELL = 0.25;
/** The height the floor is followed at: under a standing person's eyes, over tables and beds. */
const HIGH = 1.5;
/** A window's sill, a sofa's seat. */
const LOW = 0.45;
/** More overhead than this is no room: a yard, a street, the inside of a hangar still is one. */
const ROOF = 12;
/** An opening between two rooms is at most this wide, under a lintel or between bare walls, and each room this much wider than it, m. */
const BEAM = 3.2;
const WIDE = 2.2;
/** An arch out into the open is at most this wide, m. */
const ARCH = 5;
const WIDER = 0.25;
/** A lintel hangs this much under both ceilings. */
const LINTEL = 0.15;
/** Smaller than this is a nook of the room beside it, m2. */
const NOOK = 2;
/** The middle of a room that small, m2. */
const CORE = 0.4;

export interface Room {
  id: number;
  /** m2. */
  area: number;
  /** A place inside it to write its number at, on the floor. */
  at: V3;
  /** Indices into the doors that lead into it. */
  doors: number[];
  stairs: boolean;
  /** Under the open sky or beside it for the most part: a yard, a canopy, a garden. */
  outside: boolean;
}

export interface FloorPlan {
  x0: number;
  z0: number;
  w: number;
  h: number;
  /** Per column of cells its first node, -1 none; `next` the one above or below it. */
  first: Int32Array;
  next: Int32Array;
  /** Per node: its column, floor, room and whether something one cannot stand on is there. */
  col: Int32Array;
  y: Float32Array;
  room: Int32Array;
  over: Uint8Array;
  /** Free height over the floor, m. */
  ceil: Float32Array;
  n: number;
  rooms: Room[];
  /** Per door the room before it and behind it (against and along `Door.through`), -1 none. */
  sides: Int32Array;
}

/** The node under a position on the floor, -1 where there is none. */
export function nodeAt(p: FloorPlan, x: number, y: number, z: number, tall = 1): number {
  const i = Math.floor(x / CELL) - p.x0;
  const j = Math.floor(z / CELL) - p.z0;
  if (i < 0 || j < 0 || i >= p.w || j >= p.h) return -1;
  let best = -1;
  let off = tall;
  for (let n = p.first[j * p.w + i]; n >= 0; n = p.next[n]) {
    const d = Math.abs(p.y[n] - y);
    if (d < off) [best, off] = [n, d];
  }
  return best;
}

/** The room at a position, looking a little round it where the cell itself is none (somebody leaning on a wall); -1 outside. */
export function roomAt(p: FloorPlan, x: number, y: number, z: number): number {
  const n = nodeAt(p, x, y, z);
  if (n >= 0) return p.room[n];
  for (const r of [CELL, 2 * CELL])
    for (let a = 0; a < 8; a++) {
      const m = nodeAt(p, x + r * Math.cos((a * Math.PI) / 4), y, z + r * Math.sin((a * Math.PI) / 4));
      if (m >= 0) return p.room[m];
    }
  return -1;
}

export const centre = (p: FloorPlan, n: number): V3 => [((p.col[n] % p.w) + p.x0 + 0.5) * CELL, p.y[n], (Math.floor(p.col[n] / p.w) + p.z0 + 0.5) * CELL];

/** The corners of the box round some squares. */
export function boxOf(p: FloorPlan, nodes: readonly number[]): [V3, V3] {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const n of nodes) centre(p, n).forEach((v, k) => { lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); });
  return [lo, hi];
}

const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

/** The floor and its rooms; the doors of `doors` part them, and openings found besides are added to the list. */
export function floorOf(sight: Sight, tracks: readonly Track[], doors: Door[], feet: number): FloorPlan | null {
  if (!sight.index) return null;
  const reach = (o: V3, d: V3, max: number) => sight.walk(o, d, max);
  const up = (x: number, y: number, z: number) => reach([x, y + HIGH, z], [0, 1, 0], ROOF - HIGH) + HIGH;

  // ---------------------------------------------------------------- the floor, grown cell by cell
  const X: number[] = [];
  const Z: number[] = [];
  const Y: number[] = [];
  const ceil: number[] = [];
  const over: number[] = [];
  /** Four neighbours a node, -1 where something stands between. */
  const link: number[] = [];
  /** Steps that led out from under any roof: node and direction. */
  const sky: [number, number][] = [];
  const cols = new Map<number, number[]>();
  const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  const find = (i: number, j: number, y: number) => {
    for (const n of cols.get(key(i, j)) ?? []) if (Math.abs(Y[n] - y) < 0.9) return n;
    return -1;
  };
  const make = (i: number, j: number, y: number, c: number, o: number) => {
    const n = X.length;
    X.push(i);
    Z.push(j);
    Y.push(y);
    ceil.push(c);
    over.push(o);
    link.push(-1, -1, -1, -1);
    const k = key(i, j);
    const l = cols.get(k);
    if (l) l.push(n);
    else cols.set(k, [n]);
    return n;
  };
  const seed = (x: number, y: number, z: number) => {
    const i = Math.floor(x / CELL);
    const j = Math.floor(z / CELL);
    if (find(i, j, y) >= 0) return;
    const [cx, cz] = [(i + 0.5) * CELL, (j + 0.5) * CELL];
    const d = reach([cx, y + 1, cz], [0, -1, 0], 1.6);
    if (d >= 1.6) return;
    const c = up(cx, y + 1 - d, cz);
    if (c >= ROOF - 0.01 || c < 1.7) return;
    // The cell's own middle may lie behind the wall somebody leans on.
    const [dx, dz] = [cx - x, cz - z];
    const l = Math.hypot(dx, dz);
    if (l > 1e-3 && reach([x, y + 1.2, z], [dx / l, 0, dz / l], l) < l - 1e-3) return;
    make(i, j, y + 1 - d, c, 0);
  };
  for (const d of doors) for (const s of [-1, 1]) seed(d.at[0] + d.through[0] * 0.6 * s, d.at[1], d.at[2] + d.through[1] * 0.6 * s);
  for (const tr of tracks) {
    let [lx, lz] = [NaN, NaN];
    for (let k = 0; k < tr.t.length; k++) {
      const [x, z] = [tr.p[k * 3], tr.p[k * 3 + 2]];
      if (Math.hypot(x - lx, z - lz) < 0.5) continue;
      [lx, lz] = [x, z];
      seed(x, tr.p[k * 3 + 1] - feet, z);
    }
  }
  /** Where people were, as nodes once all are made. */
  const walked: number[] = [];
  /** Doors near a cell, to ask whether a step goes through one. */
  const nearDoor = new Map<number, number[]>();
  doors.forEach((d, i) => {
    const r = Math.ceil((d.width / 2 + 0.6) / CELL);
    const [a, b] = [Math.floor(d.at[0] / CELL), Math.floor(d.at[2] / CELL)];
    for (let u = -r; u <= r; u++) for (let v = -r; v <= r; v++) nearDoor.set(key(a + u, b + v), [...(nearDoor.get(key(a + u, b + v)) ?? []), i]);
  });
  const through = (i: number, j: number, y: number, dx: number, dz: number): boolean => {
    for (const k of nearDoor.get(key(i, j)) ?? []) {
      const d = doors[k];
      if (Math.abs(d.at[1] - y) > 1) continue;
      const x = (i + 0.5) * CELL - d.at[0];
      const z = (j + 0.5) * CELL - d.at[2];
      const s0 = x * d.through[0] + z * d.through[1];
      const s1 = s0 + (dx * d.through[0] + dz * d.through[1]) * CELL;
      if (s0 < 0 === s1 < 0) continue;
      const f = s0 / (s0 - s1);
      const l = x * d.along[0] + z * d.along[1] + (dx * d.along[0] + dz * d.along[1]) * CELL * f;
      if (Math.abs(l) <= d.width / 2 + 0.15) return true;
    }
    return false;
  };
  for (let n = 0; n < X.length; n++) {
    const [i, j, y] = [X[n], Z[n], Y[n]];
    const [x, z] = [(i + 0.5) * CELL, (j + 0.5) * CELL];
    for (let k = 0; k < 4; k++) {
      if (link[n * 4 + k] >= 0) continue;
      const [dx, dz] = DIRS[k];
      if (through(i, j, y, dx, dz)) continue;
      if (reach([x, y + HIGH, z], [dx, 0, dz], CELL) < CELL - 1e-4) continue;
      const had = find(i + dx, j + dz, y);
      const [nx, nz] = [x + dx * CELL, z + dz * CELL];
      let m = had;
      if (m < 0) {
        const c = up(nx, y, nz);
        if (c >= ROOF - 0.01) {
          sky.push([n, k]);
          continue;
        }
        const d = reach([nx, y + HIGH, nz], [0, -1, 0], HIGH + 0.6);
        if (d >= HIGH + 0.6 - 1e-3) continue; // a drop: the end of the floor
        const ny = y + HIGH - d;
        const high = ny > y + 0.35;
        // Something low in the way under a lintel is a window, no way into another room.
        if (reach([x, y + LOW, z], [dx, 0, dz], CELL) < CELL - 1e-4 && Math.min(c, up(x + (dx * CELL) / 2, y, z + (dz * CELL) / 2)) < ceil[n] - 0.1) continue;
        m = make(i + dx, j + dz, high ? y : ny, high ? c : c + y - ny, high ? 1 : 0);
      }
      link[n * 4 + k] = m;
      link[m * 4 + ((k + 2) % 4)] = n;
    }
  }
  const n = X.length;
  if (!n) return null;
  for (const tr of tracks)
    for (let k = 0; k < tr.t.length; k += 4) walked.push(find(Math.floor(tr.p[k * 3] / CELL), Math.floor(tr.p[k * 3 + 2] / CELL), tr.p[k * 3 + 1] - feet));

  // ------------------------------------------------------------------------------------- stairs
  const step = (m: number, k: number, far: number): number => {
    for (let q = 0; q < far && m >= 0; q++) m = link[m * 4 + k];
    return m;
  };
  const steep = new Uint8Array(n);
  for (let m = 0; m < n; m++) {
    for (const k of [0, 1]) {
      const [a, b] = [step(m, k, 2), step(m, k + 2, 2)];
      if (a >= 0 && b >= 0 && Math.abs(Y[a] - Y[b]) > 0.35 && (Y[a] - Y[m]) * (Y[m] - Y[b]) >= 0) steep[m] = 1;
    }
  }

  // A step or two up part no room: only what leads to another storey does.
  const climbed = new Uint8Array(n);
  for (let m = 0; m < n; m++) {
    if (!steep[m] || climbed[m]) continue;
    const all = [m];
    climbed[m] = 1;
    let [lo, hi] = [Y[m], Y[m]];
    for (let i = 0; i < all.length; i++)
      for (let k = 0; k < 4; k++) {
        const o = link[all[i] * 4 + k];
        if (o < 0 || !steep[o] || climbed[o]) continue;
        climbed[o] = 1;
        all.push(o);
        lo = Math.min(lo, Y[o]);
        hi = Math.max(hi, Y[o]);
      }
    if (hi - lo < 1.2) for (const o of all) steep[o] = 0;
  }

  // ----------------------------------------------- how far the next wall is, spread from the walls
  const wall = new Int32Array(n).fill(-1);
  const dist = new Float32Array(n).fill(Infinity);
  let queue: number[] = [];
  for (let m = 0; m < n; m++)
    for (let k = 0; k < 4; k++) {
      const o = link[m * 4 + k];
      if (o >= 0 && steep[o] === steep[m]) continue;
      wall[m] = m;
      dist[m] = CELL / 2;
      queue.push(m);
      break;
    }
  while (queue.length) {
    const go: number[] = [];
    for (const m of queue)
      for (let k = 0; k < 4; k++) {
        const o = link[m * 4 + k];
        if (o < 0 || steep[o] !== steep[m]) continue;
        const d = CELL * Math.hypot(X[o] - X[wall[m]], Z[o] - Z[wall[m]]) + CELL / 2;
        if (d < dist[o] - 1e-4) {
          dist[o] = d;
          wall[o] = wall[m];
          go.push(o);
        }
      }
    queue = go;
  }

  // -------------------------------- rooms from their widest places out, met at a narrow way: parted
  const root = Int32Array.from({ length: n }, (_, i) => i);
  const top = (a: number): number => {
    while (root[a] !== a) a = root[a] = root[root[a]];
    return a;
  };
  /** A narrow place between two walls that go up to the ceiling: an opening without a lintel, and no aisle between shelves. */
  const walls = (m: number): boolean => {
    const o: V3 = [(X[m] + 0.5) * CELL, Y[m] + HIGH, (Z[m] + 0.5) * CELL];
    let best: { w: number; l: number; r: number; u: V3 } | null = null;
    for (let a = 0; a < 12; a++) {
      const u: V3 = [Math.cos((a * Math.PI) / 12), 0, Math.sin((a * Math.PI) / 12)];
      const r = reach(o, u, WIDE);
      const l = reach(o, [-u[0], 0, -u[2]], WIDE);
      if (!best || l + r < best.w) best = { w: l + r, l, r, u };
    }
    if (!best || best.w > WIDE) return false;
    for (const y of [0.3, ceil[m] - 0.35]) {
      const q: V3 = [o[0], Y[m] + y, o[2]];
      if (reach(q, best.u, best.r + 0.4) >= best.r + 0.39 || reach(q, [-best.u[0], 0, -best.u[2]], best.l + 0.4) >= best.l + 0.39) return false;
    }
    return true;
  };
  /** Whether something hangs from the ceiling between two cells: a wall so thin that no cell's middle lies under it. */
  const beam = (m: number, k: number): boolean => {
    const o = link[m * 4 + k];
    if (o < 0) return false;
    const h = Math.min(Y[m] + ceil[m], Y[o] + ceil[o]) - LINTEL - 0.02;
    return h > Y[m] + HIGH && reach([(X[m] + 0.5) * CELL, h, (Z[m] + 0.5) * CELL], [DIRS[k][0], 0, DIRS[k][1]], CELL) < CELL - 1e-4;
  };
  const done = new Uint8Array(n);
  const peak = new Int32Array(n);
  const size = new Int32Array(n).fill(1);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => dist[b] - dist[a] || a - b);
  for (const m of order) {
    done[m] = 1;
    peak[m] = m;
    let mine = m;
    const around: number[] = [];
    /** Those reached under a beam only. */
    const under: number[] = [];
    for (let k = 0; k < 4; k++) {
      const o = link[m * 4 + k];
      if (o >= 0 && done[o] && steep[o] === steep[m]) {
        const r = top(o);
        if (!around.includes(r)) around.push(r);
      }
    }
    if (around.length > 1 && 2 * dist[m] <= BEAM) {
      const free = new Set<number>();
      for (let k = 0; k < 4; k++) {
        const o = link[m * 4 + k];
        if (o >= 0 && done[o] && steep[o] === steep[m] && !beam(m, k)) free.add(top(o));
      }
      under.push(...around.filter((r) => !free.has(r)));
    }
    around.sort((a, b) => Number(under.includes(a)) - Number(under.includes(b)) || dist[peak[b]] - dist[peak[a]]);
    for (const r of around) {
      const a = top(mine);
      if (a === r) continue;
      if (a !== m) {
        const [p, q] = [peak[a], peak[r]];
        const narrow = 2 * dist[m] <= BEAM && dist[p] >= dist[m] + WIDER && dist[q] >= dist[m] + WIDER;
        if (narrow && size[a] * CELL * CELL >= CORE && size[r] * CELL * CELL >= CORE) {
          if (under.includes(r) || Y[m] + ceil[m] < Math.min(Y[p] + ceil[p], Y[q] + ceil[q]) - LINTEL) continue;
          if (Math.min(dist[p], dist[q]) >= dist[m] + 2 * WIDER && 2 * dist[m] <= WIDE && walls(m)) continue;
        }
      }
      // The wider one keeps its peak.
      const [keep, lose] = a !== m && dist[peak[a]] >= dist[peak[r]] ? [a, r] : [r, a];
      root[lose] = keep;
      size[keep] += size[lose];
      mine = keep;
    }
  }

  // Small leftovers go to the room they share the longest border with.
  for (let again = true; again; ) {
    again = false;
    const border = new Map<number, Map<number, number>>();
    for (let m = 0; m < n; m++)
      for (let k = 0; k < 4; k++) {
        const o = link[m * 4 + k];
        if (o < 0) continue;
        const [a, b] = [top(m), top(o)];
        if (a === b || size[a] * CELL * CELL >= NOOK) continue;
        const l = border.get(a) ?? border.set(a, new Map()).get(a)!;
        l.set(b, (l.get(b) ?? 0) + 1);
      }
    for (const [a, l] of border) {
      if (top(a) !== a) continue;
      const to = [...l].map(([b, c]) => [top(b), c]).filter(([b]) => b !== a).sort((p, q) => q[1] - p[1])[0];
      if (!to) continue;
      root[a] = to[0];
      size[to[0]] += size[a];
      again = true;
    }
  }

  // ------------------------------------------------------------- numbers, doors between, the table
  const ids = new Map<number, number>();
  const rooms: Room[] = [];
  const room = new Int32Array(n).fill(-1);
  const best = new Float32Array(n);
  for (let m = 0; m < n; m++) {
    const r = top(m);
    if (size[r] * CELL * CELL < NOOK / 2) continue;
    let id = ids.get(r);
    if (id === undefined) {
      id = rooms.length;
      ids.set(r, id);
      rooms.push({ id, area: 0, at: [0, 0, 0], doors: [], stairs: false, outside: false });
    }
    room[m] = id;
    const q = rooms[id];
    q.area += CELL * CELL;
    if (steep[m]) best[id]++;
    if (dist[m] > (best[n - 1 - id] || 0)) {
      best[n - 1 - id] = dist[m];
      q.at = [(X[m] + 0.5) * CELL, Y[m], (Z[m] + 0.5) * CELL];
    }
  }
  rooms.forEach((q) => (q.stairs = best[q.id] * CELL * CELL > q.area / 2));

  // Out into the open through an arch: a run of such steps no wider than one. A canopy's edge goes all the way round.
  type Step = { a: number; b: number; x: number; y: number; z: number; dx: number; dz: number };
  const runs = (steps: Step[]): Step[][] => {
    const used = new Uint8Array(steps.length);
    const grid = new Map<number, number[]>();
    steps.forEach((s, i) => {
      const c = key(Math.floor(s.x / CELL / 2), Math.floor(s.z / CELL / 2));
      const l = grid.get(c);
      if (l) l.push(i);
      else grid.set(c, [i]);
    });
    const out: Step[][] = [];
    steps.forEach((s, i) => {
      if (used[i]) return;
      used[i] = 1;
      const run = [s];
      for (const r of run)
        for (let u = -1; u <= 1; u++)
          for (let v = -1; v <= 1; v++)
            for (const j of grid.get(key(Math.floor(r.x / CELL / 2) + u, Math.floor(r.z / CELL / 2) + v)) ?? []) {
              const q = steps[j];
              if (used[j] || q.a !== r.a || q.b !== r.b || Math.hypot(q.x - r.x, q.z - r.z) > CELL * 1.5 || Math.abs(q.y - r.y) > 0.9) continue;
              used[j] = 1;
              run.push(q);
            }
      out.push(run);
    });
    return out;
  };
  const opening = (run: Step[]): Omit<Door, 'name' | 'source' | 'leaves'> => {
    const c = run.reduce((s, r) => [s[0] + r.x, s[1] + r.y, s[2] + r.z], [0, 0, 0]).map((v) => v / run.length) as V3;
    let [tx, tz] = [run.reduce((s, r) => s + r.dx, 0), run.reduce((s, r) => s + r.dz, 0)];
    const l = Math.hypot(tx, tz) || 1;
    [tx, tz] = [tx / l, tz / l];
    let [lo, hi] = [0, 0];
    for (const r of run) {
      const u = (r.x - c[0]) * -tz + (r.z - c[2]) * tx;
      lo = Math.min(lo, u);
      hi = Math.max(hi, u);
    }
    return { at: c, along: [-tz, tx], through: [tx, tz], width: hi - lo + CELL };
  };
  const out = sky.flatMap(([m, k]): Step[] => (room[m] < 0 ? [] : [{ a: room[m], b: -1, x: (X[m] + 0.5 + DIRS[k][0] / 2) * CELL, y: Y[m], z: (Z[m] + 0.5 + DIRS[k][1] / 2) * CELL, dx: DIRS[k][0], dz: DIRS[k][1] }]));
  const arches = runs(out).filter((run) => {
    const o = opening(run);
    const h = up(o.at[0] - o.through[0] * 0.2, o.at[1], o.at[2] - o.through[1] * 0.2);
    return run.length >= 2 && o.width >= 0.65 && o.width <= ARCH && h <= 4;
  });

  // A room whose edge is open sky for a good part is no room; nor is what only hangs on such a one by an opening.
  const rim = new Float32Array(rooms.length);
  const open = new Float32Array(rooms.length);
  const beside: Set<number>[] = rooms.map(() => new Set());
  for (let m = 0; m < n; m++) {
    const r = room[m];
    if (r < 0) continue;
    for (let k = 0; k < 4; k++) {
      const o = link[m * 4 + k];
      if (o < 0) rim[r]++;
      else if (room[o] !== r && room[o] >= 0) beside[r].add(room[o]);
    }
  }
  for (const s of out) open[s.a]++;
  for (const run of arches) open[run[0].a] -= run.length;
  for (const q of rooms) q.outside = open[q.id] * CELL > 3 && open[q.id] > 0.12 * rim[q.id];

  // Doors known already may lead further inside, and where people were is a place: a hedge by the yard is neither.
  const kept = new Set<number>();
  const at = (x: number, y: number, z: number) => {
    const m = find(Math.floor(x / CELL), Math.floor(z / CELL), y);
    return m < 0 ? -1 : room[m];
  };
  for (const d of doors) for (const s of [-0.6, 0.6]) kept.add(at(d.at[0] + d.through[0] * s, d.at[1], d.at[2] + d.through[1] * s));
  for (let k = 0, m = 0; k < walked.length; k++) if ((m = walked[k]) >= 0) kept.add(room[m]);
  const asked = new Set<number>();
  for (const q of rooms) {
    if (q.outside || asked.has(q.id)) continue;
    // All that hangs together without going through the open.
    const all = [q.id];
    asked.add(q.id);
    for (let i = 0; i < all.length; i++)
      for (const r of beside[all[i]])
        if (!rooms[r].outside && !asked.has(r)) {
          asked.add(r);
          all.push(r);
        }
    if (all.some((r) => kept.has(r)) || !all.some((r) => [...beside[r]].some((o) => rooms[o].outside))) continue;
    for (const r of all) rooms[r].outside = true;
  }
  // Outside is not parted: one yard, hedges and all.
  const to = rooms.map((q) => q.id);
  const last = (r: number): number => (to[r] === r ? r : last(to[r]));
  for (const q of rooms) if (q.outside) for (const r of beside[q.id]) if (rooms[r].outside && last(r) !== last(q.id)) to[Math.max(last(r), last(q.id))] = Math.min(last(r), last(q.id));
  const slim: Room[] = [];
  const now = rooms.map((q) => (to[q.id] === q.id ? slim.push({ ...q, id: slim.length }) - 1 : -1));
  for (const q of rooms) {
    if (to[q.id] === q.id) continue;
    now[q.id] = now[last(q.id)];
    slim[now[q.id]].area += q.area;
  }
  for (let m = 0; m < n; m++) if (room[m] >= 0) room[m] = now[room[m]];
  rooms.splice(0, rooms.length, ...slim);

  // Openings between two rooms that no door in the list tells of, a run of steps each.
  const cross: Step[] = [];
  for (let m = 0; m < n; m++)
    for (const k of [0, 1]) {
      const o = link[m * 4 + k];
      if (o < 0 || room[o] === room[m] || room[o] < 0 || room[m] < 0) continue;
      const [dx, dz] = DIRS[k];
      const f = room[m] < room[o] ? 1 : -1;
      cross.push({ a: Math.min(room[m], room[o]), b: Math.max(room[m], room[o]), x: (X[m] + 0.5 + dx / 2) * CELL, y: (Y[m] + Y[o]) / 2, z: (Z[m] + 0.5 + dz / 2) * CELL, dx: dx * f, dz: dz * f });
    }
  let extra = 0;
  /** Those found here know their rooms. */
  const between = new Map<Door, [number, number]>();
  const found = (run: Step[], a: number, b: number) => {
    const d: Door = { name: `#${++extra}`, source: 'shape', ...opening(run), leaves: [] };
    between.set(d, [a, b]);
    doors.push(d);
  };
  for (const run of runs(cross)) found(run, run[0].a, run[0].b);
  let yard = -1;
  for (const run of arches) {
    const r = now[run[0].a];
    if (rooms[r].outside) continue;
    if (yard < 0) yard = rooms.push({ id: rooms.length, area: 0, at: [0, 0, 0], doors: [], stairs: false, outside: true }) - 1;
    found(run, r, yard);
  }

  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let m = 0; m < n; m++) {
    x0 = Math.min(x0, X[m]);
    x1 = Math.max(x1, X[m]);
    z0 = Math.min(z0, Z[m]);
    z1 = Math.max(z1, Z[m]);
  }
  const w = x1 - x0 + 1;
  const h = z1 - z0 + 1;
  const plan: FloorPlan = { x0, z0, w, h, first: new Int32Array(w * h).fill(-1), next: new Int32Array(n).fill(-1), col: new Int32Array(n), y: Float32Array.from(Y), room, over: Uint8Array.from(over), ceil: Float32Array.from(ceil), n, rooms, sides: new Int32Array(0) };
  for (let m = 0; m < n; m++) {
    const c = (Z[m] - z0) * w + X[m] - x0;
    plan.col[m] = c;
    plan.next[m] = plan.first[c];
    plan.first[c] = m;
  }
  const side = (d: Door, s: number): number => {
    for (const off of [0.45, 0.7, 0.3, 1]) {
      const r = roomAt(plan, d.at[0] + d.through[0] * off * s, d.at[1], d.at[2] + d.through[1] * off * s);
      if (r >= 0) return r;
    }
    return -1;
  };
  // An opening with one room on both sides parts nothing: a gap between shelves, a pillar by a wall.
  const real = doors.map((d) => ({ d, a: between.get(d)?.[0] ?? side(d, -1), b: between.get(d)?.[1] ?? side(d, 1) })).filter((x) => x.d.source === 'level' || (x.a >= 0 && x.b >= 0 && x.a !== x.b));
  doors.splice(0, doors.length, ...real.map((x) => x.d));
  plan.sides = Int32Array.from(real.flatMap((x) => [x.a, x.b]));
  real.forEach((x, i) => {
    for (const r of new Set([x.a, x.b])) if (r >= 0) rooms[r].doors.push(i);
  });
  return plan;
}
