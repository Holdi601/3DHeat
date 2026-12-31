/**
 * Who looks where, painted on the floor of the 3D view: everybody's view as a fan that ends at the walls, the floor
 * of the rooms gone into that nobody has looked at yet, and the ways in nobody watches. See-through triangles, seven
 * floats a vertex, a little above the floor (`FrameParams.groundTris`). Pure; made anew only when the moment moves.
 */

import { CELL, nodeAt, roomAt, type FloorPlan } from './floor';
import { wrap } from './kit';
import type { Door, RoomLog, TeamReport, Tone, V3, Watch } from './types';
import { FAN_HALF, FAR, inFan, NEVER, RAYS } from './watch';

export type Rgb = [number, number, number];
export interface Paint {
  data: Float32Array;
  count: number;
}

/** Colours people are told apart by; none is the amber of what nobody looks at or the white of the doors. */
export const PEOPLE: Rgb[] = [[0.27, 0.78, 1], [1, 0.55, 0.85], [0.6, 0.95, 0.4], [0.75, 0.6, 1], [0.9, 1, 0.45], [0.3, 0.95, 0.85], [1, 0.62, 0.5], [0.55, 0.65, 1]];
const OPEN: Rgb = [1, 0.62, 0.05];
const WATCHED: Rgb = [0.95, 1, 0.95];
const TONES: Record<Tone, Rgb> = { look: OPEN, good: [0.3, 0.9, 0.5], fact: [0.75, 0.82, 0.9] };
/** Above the floor, m. */
const UP = 0.05;
/** Between two rings of a fan: the floor under it may rise. */
const RING = 1;
const BETWEEN = (2 * FAN_HALF) / (RAYS - 1);
/** A way in counts as looked at up to this far before it (its leaf may stand there). */
const BEFORE = 0.35;

/** A list of vertices that grows and is used again. */
class Tris {
  a = new Float32Array(7 * 3000);
  n = 0;
  vert(x: number, y: number, z: number, c: Rgb, alpha: number): void {
    if (this.n + 7 > this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    const { a, n } = this;
    a[n] = x;
    a[n + 1] = y;
    a[n + 2] = z;
    a[n + 3] = c[0];
    a[n + 4] = c[1];
    a[n + 5] = c[2];
    a[n + 6] = alpha;
    this.n = n + 7;
  }
}

/** Every person's colour, the same in all rounds: by their place among their own side. */
export function coloursOf(rep: TeamReport): Map<number, Rgb> {
  const out = new Map<number, Rgb>();
  const sides = new Map<number, number[]>();
  for (const w of rep.watch) w.people.forEach((p, q) => {
    const l = sides.get(w.side[q]) ?? sides.set(w.side[q], []).get(w.side[q])!;
    if (!l.includes(p)) l.push(p);
  });
  for (const l of sides.values()) l.sort((a, b) => a - b).forEach((p, i) => out.set(p, PEOPLE[i % PEOPLE.length]));
  return out;
}

/** The rooms' numbers: the first one gone into is 1, and keeps it in later rounds; where a team only set out from comes last. */
export function roomNumbers(rep: Pick<TeamReport, 'rooms' | 'watch'>): Map<number, number> {
  const out = new Map<number, number>();
  const began = (l: RoomLog) => rep.watch.some((w) => w.round === l.round && beganIn(l, w));
  const rooms = [...rep.rooms].sort((a, b) => a.round - b.round || a.t - b.t);
  for (const l of [...rooms.filter((l) => !began(l)), ...rooms.filter(began)]) if (!out.has(l.room)) out.set(l.room, out.size + 1);
  return out;
}

/** Squares of floor as rows of quads, `take` those to paint. */
function squares(o: Tris, p: FloorPlan, order: Int32Array, take: (n: number) => boolean, c: Rgb, alpha: number, k: number): void {
  for (let i = 0; i < order.length; i++) {
    const n = order[i];
    if (!take(n)) continue;
    let m = n;
    // On to the right while the next square lies beside it, as high, and is painted too.
    while (i + 1 < order.length && p.col[order[i + 1]] === p.col[m] + 1 && p.col[order[i + 1]] % p.w !== 0 && Math.abs(p.y[order[i + 1]] - p.y[n]) < 0.03 && take(order[i + 1])) m = order[++i];
    const x0 = ((p.col[n] % p.w) + p.x0) * CELL * k;
    const x1 = ((p.col[m] % p.w) + p.x0 + 1) * CELL * k;
    const z0 = (Math.floor(p.col[n] / p.w) + p.z0) * CELL * k;
    const z1 = z0 + CELL * k;
    const y = (Math.max(p.y[n], p.y[m]) + UP) * k;
    for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z0], [x1, z1], [x0, z1]]) o.vert(x, y, z, c, alpha);
  }
}

/** Nodes in the order `squares` joins them: storey by storey, row by row. */
function inRows(p: FloorPlan, nodes: number[]): Int32Array {
  return Int32Array.from(nodes.sort((a, b) => Math.round(p.y[a] / 2) - Math.round(p.y[b] / 2) || p.col[a] - p.col[b]));
}

/** Squares picked by a finding, painted in its tone. */
export function floorMarks(p: FloorPlan, marks: { nodes: number[]; tone: Tone }[], upm: number): Paint | null {
  const o = new Tris();
  for (const m of marks) squares(o, p, inRows(p, [...m.nodes]), () => true, TONES[m.tone], 0.5, upm);
  return o.n ? { data: o.a.slice(0, o.n), count: o.n / 7 } : null;
}

/** The room a team set out from is none it had to look through. */
export const beganIn = (l: RoomLog, w: Pick<Watch, 't0'>): boolean => l.t < w.t0 + 1;

export interface Seat {
  /** Eyes, view and the free distances of the fan's rays, m, between two samples. */
  eye: V3;
  yaw: number;
  free: Float32Array;
}

/** Somebody's view at a moment, between the two samples round it; null while down or away from every room. */
export function seatAt(w: Watch, q: number, t: number): Seat | null {
  const P = w.people.length;
  const x = Math.min(w.ticks - 1, Math.max(0, (t - w.t0) / w.tick));
  let a = Math.floor(x);
  let b = Math.min(w.ticks - 1, a + 1);
  let f = x - a;
  const there = (k: number) => !Number.isNaN(w.eye[(k * P + q) * 3]);
  if (!there(a) && !there(b)) return null;
  if (!there(a)) (a = b), (f = 0);
  if (!there(b)) (b = a), (f = 0);
  const [i, j] = [a * P + q, b * P + q];
  // Over more than a step apart: put somewhere else, not walked.
  if (Math.hypot(w.eye[j * 3] - w.eye[i * 3], w.eye[j * 3 + 2] - w.eye[i * 3 + 2]) > 4) f = Math.round(f);
  const free = new Float32Array(RAYS);
  for (let r = 0; r < RAYS; r++) {
    const [u, v] = [w.free[i * RAYS + r] / 10, w.free[j * RAYS + r] / 10];
    // A wall's edge between the two: never through it.
    free[r] = f === 0 ? u : f === 1 ? v : Math.abs(u - v) > 1 ? Math.min(u, v) : u + (v - u) * f;
  }
  return {
    eye: [0, 1, 2].map((c) => w.eye[i * 3 + c] + (w.eye[j * 3 + c] - w.eye[i * 3 + c]) * f) as V3,
    yaw: w.yaw[i] + wrap(w.yaw[j] - w.yaw[i]) * f,
    free,
  };
}

/** A view as a fan on the floor, fainter further off, as far as its rays go. */
function fan(o: Tris, p: FloorPlan, s: Seat, c: Rgb, k: number, strength: number): void {
  const [ex, ey, ez] = s.eye;
  const n0 = nodeAt(p, ex, ey - 1.3, ez, 1.2);
  const y0 = n0 >= 0 ? p.y[n0] : ey - 1.6;
  const A = (r: number) => strength * (1 - (0.7 * r) / FAR);
  const wedge = (a0: number, r0: number, a1: number, r1: number) => {
    const n = Math.max(1, Math.ceil(Math.max(r0, r1) / RING));
    const [s0, c0, s1, c1] = [Math.sin(a0), -Math.cos(a0), Math.sin(a1), -Math.cos(a1)];
    let [h0, h1] = [y0, y0];
    let was: number[] = [ex, y0, ez, 0, ex, y0, ez, 0];
    for (let i = 1; i <= n; i++) {
      const [d0, d1] = [(r0 * i) / n, (r1 * i) / n];
      const now = [ex + s0 * d0, 0, ez + c0 * d0, d0, ex + s1 * d1, 0, ez + c1 * d1, d1];
      const [m0, m1] = [nodeAt(p, now[0], h0, now[2], 0.6), nodeAt(p, now[4], h1, now[6], 0.6)];
      if (m0 >= 0) h0 = p.y[m0];
      if (m1 >= 0) h1 = p.y[m1];
      now[1] = h0;
      now[5] = h1;
      const v = (q: number[], e: number) => o.vert(q[e] * k, (q[e + 1] + UP * 1.4) * k, q[e + 2] * k, c, A(q[e + 3]));
      v(was, 0);
      v(now, 0);
      v(now, 4);
      if (i > 1) {
        v(was, 0);
        v(now, 4);
        v(was, 4);
      }
      was = now;
    }
  };
  for (let i = 0; i + 1 < RAYS; i++) {
    const a = s.yaw - FAN_HALF + i * BETWEEN;
    const [u, v] = [s.free[i], s.free[i + 1]];
    if (Math.abs(u - v) < 1) wedge(a, u, a + BETWEEN, v);
    else {
      wedge(a, u, a + BETWEEN / 2, u);
      wedge(a + BETWEEN / 2, v, a + BETWEEN, v);
    }
  }
}

/** Whether a view reaches a way in. */
function meets(s: Seat, d: Door): boolean {
  const [x, z] = [d.at[0] - s.eye[0], d.at[2] - s.eye[2]];
  const far = Math.hypot(x, z);
  if (Math.abs(s.eye[1] - 1.3 - d.at[1]) > 1.6) return false;
  if (far < 0.8) return true;
  const f = Math.max(0.3, far - BEFORE) / far;
  const tenths = Uint8Array.from(s.free, (r) => Math.min(255, r * 10));
  return inFan(tenths, 0, s.yaw, x * f, z * f);
}

export interface Now {
  /** Per person of the side seen now. */
  seats: { person: number; seat: Seat }[];
  /** Ways into the rooms they are in that lead on to where they have not been, and whether somebody looks there. */
  doors: { door: number; watched: boolean }[];
  /** Square metres of the rooms gone into that nobody has looked at up to now. */
  open: number;
}

/**
 * The paint of one report for one side (`side` -1: everybody's fans, no floor left open), moment by moment. The same
 * moment again gives the same array, so nothing is uploaded twice.
 */
export function painterOf(rep: TeamReport, upm: number, side: number): { at: (round: number, t: number) => Paint | null; now: (round: number, t: number) => Now | null } {
  const p = rep.plan;
  const colours = coloursOf(rep);
  const o = new Tris();
  /** The floor left open changes four times a second at most: kept apart from the fans. */
  const still = new Tris();
  let stillAt = '';
  let openNow = 0;
  let last: { key: string; paint: Paint | null } | null = null;
  const rounds = new Map<number, { w: Watch; seen: Uint16Array | null; rooms: { t: number; room: number; order: Int32Array }[] }>();
  const orders = new Map<number, Int32Array>();
  let floorOf: Map<number, number[]> | null = null;
  const orderOf = (room: number): Int32Array => {
    // One look at the floor for all rooms: one for each room held a frame.
    if (!floorOf) {
      floorOf = new Map();
      for (let n = 0; n < p!.n; n++) {
        if (p!.over[n]) continue;
        const l = floorOf.get(p!.room[n]);
        if (l) l.push(n);
        else floorOf.set(p!.room[n], [n]);
      }
    }
    let l = orders.get(room);
    if (!l) orders.set(room, (l = inRows(p!, floorOf.get(room) ?? [])));
    return l;
  };
  const roundOf = (round: number) => {
    let r = rounds.get(round);
    if (r || !p) return r ?? null;
    const w = rep.watch.find((x) => x.round === round);
    if (!w) return null;
    const i = w.sides.indexOf(side);
    r = { w, seen: i < 0 ? null : w.seen[i], rooms: i < 0 ? [] : rep.rooms.filter((l) => l.round === round && l.side === side && !beganIn(l, w)).map((l) => ({ t: l.t, room: l.room, order: orderOf(l.room) })) };
    rounds.set(round, r);
    return r;
  };
  const now = (round: number, t: number): Now | null => {
    const r = roundOf(round);
    if (!r || !p || t < r.w.t0 - 1 || t > r.w.t0 + r.w.ticks * r.w.tick + 1) return null;
    const seats = r.w.people.flatMap((person, q) => {
      if (side >= 0 && r.w.side[q] !== side) return [];
      const seat = seatAt(r.w, q, t);
      return seat ? [{ person, seat }] : [];
    });
    const been = new Set(rep.rooms.filter((l) => l.round === round && l.side === side && l.t <= t).map((l) => l.room));
    const inside = new Set(side < 0 ? [] : seats.map((s) => roomAt(p, s.seat.eye[0], s.seat.eye[1] - 1.3, s.seat.eye[2])));
    const doors = rep.doors.flatMap((d, i) => {
      const [a, b] = [p.sides[i * 2], p.sides[i * 2 + 1]];
      if (a === b || a < 0 || b < 0 || p.rooms[a].outside || p.rooms[b].outside) return [];
      if (!((inside.has(a) && !been.has(b)) || (inside.has(b) && !been.has(a)))) return [];
      return [{ door: i, watched: seats.some((s) => meets(s.seat, d)) }];
    });
    const tick = Math.max(0, Math.floor((t - r.w.t0) / r.w.tick + 1e-6));
    const key = `${round}|${tick}|${been.size}`;
    if (key !== stillAt) {
      stillAt = key;
      still.n = 0;
      openNow = 0;
      const until = Math.min(NEVER - 1, Math.round(tick * r.w.tick * 10));
      if (r.seen)
        for (const x of r.rooms) {
          if (x.t > t) continue;
          squares(still, p, x.order, (n) => { const open = r.seen![n] > until; if (open) openNow++; return open; }, OPEN, 0.3, upm);
        }
      openNow *= CELL * CELL;
    }
    return { seats, doors, open: openNow };
  };
  return {
    now,
    at(round, t) {
      const key = `${round}|${t.toFixed(3)}`;
      if (last?.key === key) return last.paint;
      const s = now(round, t);
      let paint: Paint | null = null;
      if (s && p) {
        o.n = 0;
        for (const { person, seat } of s.seats) fan(o, p, seat, colours.get(person) ?? WATCHED, upm, 0.42);
        for (const x of s.doors) strip(o, rep.doors[x.door], x.watched ? WATCHED : OPEN, x.watched ? 0.1 : 0.2, upm);
        const n = still.n + o.n;
        if (n) {
          const data = new Float32Array(n);
          data.set(still.a.subarray(0, still.n));
          data.set(o.a.subarray(0, o.n), still.n);
          paint = { data, count: n / 7 };
        }
      }
      last = { key, paint };
      return paint;
    },
  };
}

/** A bar on the floor across a way in. */
function strip(o: Tris, d: Door, c: Rgb, half: number, k: number): void {
  const [ax, az] = [(d.along[0] * d.width) / 2, (d.along[1] * d.width) / 2];
  const [tx, tz] = [d.through[0] * half, d.through[1] * half];
  const v = (s: number, u: number) => o.vert((d.at[0] + ax * s + tx * u) * k, (d.at[1] + UP * 2) * k, (d.at[2] + az * s + tz * u) * k, c, 0.9);
  for (const [s, u] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) v(s, u);
}
