/**
 * Whether somebody in a vehicle can be seen from outside, and what they sit on: from the vehicle's own shape, its
 * highest surface over each place (`topsOf`). A cab, a cabin or a hull has its roof there; a bed, a boat or a jeep
 * without a roof has its floor or its seats, with something higher on both sides; a quad or a motorcycle is narrower
 * than a car. Whatever is not clearly open counts as closed: nobody sticks out of a hull.
 */

import type { Template } from './kit';

/** The highest surface of a figure over its footprint: `nx` by `nz` cells of `cell` metres from `x0`, `z0` on; NaN: nothing there. */
export interface Tops {
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  y: Float32Array;
}

/** Cells at most along the figure, their least size, and the longest figure one is worked out for (metres): no ship. */
const CELLS = 80;
const CELL = 0.1;
const LONGEST = 40;

/** What a figure's seats are found by: its box and its `Tops` (or its triangles, from which they are worked out). */
export type Shape = Pick<Template, 'min' | 'max' | 'tops'> & Partial<Pick<Template, 'rig' | 'bare' | 'team' | 'fixed'>>;

/** A figure's `Shape` without its triangles, to be kept or sent on. */
export const shapeOf = (t: Template): Shape => ({ min: [...t.min], max: [...t.max], tops: topsOf(t) });

const cache = new WeakMap<Shape, Tops | null>();

/** A figure's `Tops`; null for a person, a ship, and one whose triangles are not here. */
export function topsOf(t: Shape): Tops | null {
  if (t.tops !== undefined) return t.tops;
  if (t.rig || t.bare || !t.team || !t.fixed) return null;
  let m = cache.get(t);
  if (m === undefined) cache.set(t, (m = makeTops({ min: t.min, max: t.max, team: t.team, fixed: t.fixed })));
  return m;
}

function makeTops(t: Pick<Template, 'min' | 'max' | 'team' | 'fixed'>): Tops | null {
  const long = t.max[0] - t.min[0];
  const wide = t.max[2] - t.min[2];
  if (!(long > 0.3 && wide > 0.1) || Math.max(long, wide) > LONGEST) return null;
  const cell = Math.max(CELL, long / CELLS, wide / CELLS);
  const nx = Math.ceil(long / cell) + 1;
  const nz = Math.ceil(wide / cell) + 1;
  const [x0, z0] = [t.min[0], t.min[2]];
  const y = new Float32Array(nx * nz).fill(NaN);
  const put = (i: number, k: number, h: number) => {
    if (i < 0 || k < 0 || i >= nx || k >= nz) return;
    const c = i * nz + k;
    if (!(y[c] >= h)) y[c] = h;
  };
  const edge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const n = Math.min(4 * CELLS, Math.ceil((2 * Math.hypot(bx - ax, bz - az)) / cell));
    for (let s = 0; s <= n; s++) {
      const w = n ? s / n : 0;
      put(Math.floor((ax + (bx - ax) * w - x0) / cell), Math.floor((az + (bz - az) * w - z0) / cell), ay + (by - ay) * w);
    }
  };
  for (const d of [t.team, t.fixed]) {
    for (let o = 0; o + 20 < d.length; o += 21) {
      const ax = d[o], ay = d[o + 1], az = d[o + 2];
      const bx = d[o + 7], by = d[o + 8], bz = d[o + 9];
      const cx = d[o + 14], cy = d[o + 15], cz = d[o + 16];
      // The edges for what stands upright or is smaller than a cell, the cells' middles for what lies over them.
      edge(ax, ay, az, bx, by, bz);
      edge(bx, by, bz, cx, cy, cz);
      edge(cx, cy, cz, ax, ay, az);
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-9) continue;
      const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - x0) / cell));
      const k1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - z0) / cell));
      const k0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - z0) / cell));
      for (let i = Math.max(0, Math.floor((Math.min(ax, bx, cx) - x0) / cell)); i <= i1; i++) {
        const px = x0 + (i + 0.5) * cell;
        for (let k = k0; k <= k1; k++) {
          const pz = z0 + (k + 0.5) * cell;
          const u = ((px - ax) * (cz - az) - (cx - ax) * (pz - az)) / area;
          const v = ((bx - ax) * (pz - az) - (px - ax) * (bz - az)) / area;
          if (u >= 0 && v >= 0 && u + v <= 1) put(i, k, ay + u * (by - ay) + v * (cy - ay));
        }
      }
    }
  }
  return { x0, z0, cell, nx, nz, y };
}

/** The highest surface within `r` metres of a place; NaN: none. */
export function topAt(m: Tops, x: number, z: number, r = 0): number {
  let h = NaN;
  const i1 = Math.floor((x + r - m.x0) / m.cell);
  const k1 = Math.floor((z + r - m.z0) / m.cell);
  for (let i = Math.floor((x - r - m.x0) / m.cell); i <= i1; i++) {
    if (i < 0 || i >= m.nx) continue;
    for (let k = Math.floor((z - r - m.z0) / m.cell); k <= k1; k++) {
      if (k < 0 || k >= m.nz) continue;
      const y = m.y[i * m.nz + k];
      if (!(h >= y)) h = Number.isNaN(y) ? h : y;
    }
  }
  return h;
}

/** Classes whose crew sits under armour or a roof whatever the shape says. */
const ARMOURED = /tank|mbt|ifv|apc|spaa|artillery|mlrs|\bsam\b|submarine|mrap|bomber|fighter|\bbus\b|\bradar\b/i;
/** A gun, a mortar or a launcher on the ground: its crew is behind it, not on it. This far (metres), and from one to the next. */
const CREWED = /emplacement|mortar|\btowed|manpads/i;
const BEHIND = 0.4;
const BESIDE = 0.8;
/** Narrower than this (metres) somebody sits astride it, on what lies this high (metres): higher is a rider the figure has already, lower no seat. */
const NARROW = 1.45;
const SADDLE = [0.35, 1.15] as const;
/** Longer than this (metres) the crew is below its deck. */
const DECKED = 15;
/** What they sit on lies under this share of the vehicle's height, or it is its roof. */
const ROOF = 0.62;
/** How much higher both sides are (metres), and how far out they are looked for: across a wide vehicle over most of its width, a seat at one side of a truck's bed is far from the other. */
const SIDE = 0.12;
const REACH = 1.3;
const ACROSS = 0.85;
/** From the hips' joint down to what somebody sits on. */
const SEATED = 0.1;
/** How far out of a hatch somebody comes who the recording says looks out: the hips' joint this far under the rim. */
const HATCH = 0.42;

/** Whether there is a seat at a place: low enough to be no roof, and enclosed: both sides higher, or before and behind it. */
function openAt(m: Tops, t: Shape, s: number, ahead: number, right: number): boolean {
  if (!(s <= t.min[1] + ROOF * (t.max[1] - t.min[1]))) return false;
  const wide = Math.max(REACH, ACROSS * (t.max[2] - t.min[2]));
  const higher = (dx: number, dz: number) => {
    for (let d = 0.2; d <= (dz ? wide : REACH); d += m.cell) if (topAt(m, ahead + dx * d, right + dz * d) >= s + SIDE) return true;
    return false;
  };
  return (higher(0, -1) && higher(0, 1)) || (higher(1, 0) && higher(-1, 0));
}

/** Nobody is to be seen in one of these, whatever its shape. */
const closed = (t: Shape, cls: string) => ARMOURED.test(cls) || t.max[0] - t.min[0] > DECKED;

/**
 * How high the feet of somebody sitting at `ahead`, `right` of the vehicle's frame are, whose hips are `hip` over
 * them; null: they are inside, not to be seen. `out`: the recording says they look out of the hatch.
 */
export function seatHeight(t: Shape, cls: string, ahead: number, right: number, hip: number, out: boolean): number | null {
  if (CREWED.test(cls)) return t.min[1];
  const m = topsOf(t);
  if (!m) return null;
  const s = topAt(m, ahead, right, 0.12);
  if (!Number.isFinite(s)) return null;
  if (out) return s - HATCH - hip;
  if (closed(t, cls)) return null;
  if (t.max[2] - t.min[2] < NARROW) return s - t.min[1] >= SADDLE[0] && s - t.min[1] <= SADDLE[1] ? s + SEATED - hip : null;
  if (!openAt(m, t, s, ahead, right)) return null;
  // On a floor their feet stand on it, a bench under them; on a seat with room before it, below.
  const before = topAt(m, ahead + 0.45, right, 0.1);
  return before < s - 0.15 ? s + SEATED - hip : s;
}

/** The places a figure has for people nobody knows the seat of: `cab` of them under its roof, then these, metres forward and right. */
export interface Seats {
  cab: number;
  open: readonly (readonly [number, number])[];
  /** Behind it, whatever place the recording has for them: a gun on the ground. */
  behind?: true;
}

/** Metres from one seat to the next, along and across the vehicle; how much higher than its lowest open seat a roof is that has a cab under it, and its least size. */
const PITCH = 0.85;
const APART = 0.6;
const CAB_UP = 0.8;
const CAB_LONG = 0.6;
const CAB_WIDE = 1;
/** Seats are within this share of the width from the middle (further out are steps and tanks), their legs have room before them up to this high (metres). */
const OUTERMOST = 0.38;
const LEGS = 0.35;
/** Where nobody knows the seats, none in this share of the length from the front (a bonnet), none over this share of the height (what is strapped on). */
const BONNET = 0.2;
const LOW = 0.58;
/** Behind a cab a bed goes on: another row this near (metres), as high to this. A gap between the cab and a box is none. */
const NEXT = 1.1;
const EVEN = 0.15;
/** A bed too short for a second row (a pickup's) is one by its even floor: at least this long (metres). A gap is shorter. */
const SHORT_BED = 1.1;
/** The second one aboard is at the gun on the bed, not beside the driver. */
const GUNNED = /technical/i;
const NO_SEATS: Seats = { cab: 0, open: [] };
const seats = new WeakMap<Tops, Seats>();

/** A figure's `Seats`: the outer ones first, from the front to the back, then those between them. None open: nobody is to be seen. */
export function seatsOf(t: Shape, cls: string): Seats {
  if (closed(t, cls)) return NO_SEATS;
  const m = topsOf(t);
  if (!m) return NO_SEATS;
  let l = seats.get(m);
  if (!l && CREWED.test(cls)) {
    const [x, z] = [t.min[0] - BEHIND, (t.max[2] + t.min[2]) / 2];
    seats.set(m, (l = { cab: 0, open: [[x, z], [x, z + BESIDE], [x, z - BESIDE]], behind: true }));
  }
  if (!l) seats.set(m, (l = findSeats(t, m, GUNNED.test(cls))));
  return l;
}

function findSeats(t: Shape, m: Tops, gunned: boolean): Seats {
  const mid = (t.max[0] + t.min[0]) / 2;
  if (t.max[2] - t.min[2] < NARROW) return { cab: 0, open: [[mid - 0.1, (t.max[2] + t.min[2]) / 2], [mid - 0.6, (t.max[2] + t.min[2]) / 2]] };
  const side = (t.max[2] + t.min[2]) / 2;
  const far = OUTERMOST * (t.max[2] - t.min[2]);
  const rows: { x: number; y: number; z: number[] }[] = [];
  let low = Infinity;
  let last = Infinity;
  for (let x = t.max[0] - BONNET * (t.max[0] - t.min[0]); x > t.min[0] + 0.3; x -= m.cell) {
    if (last - x < PITCH) continue;
    const row: number[] = [];
    let y = 0;
    for (let z = side - far; z <= side + far; z += m.cell) {
      const s = topAt(m, x, z, 0.12);
      // A seat is even: no slope, no edge.
      if (!Number.isFinite(s) || s - topAt(m, x, z) > 0.06 || s - t.min[1] < SADDLE[0] || s - t.min[1] > LOW * (t.max[1] - t.min[1]) || topAt(m, x + 0.3, z, 0.1) > s + LEGS || !openAt(m, t, s, x, z)) continue;
      row.push(z);
      y += s;
      low = Math.min(low, s);
    }
    if (!row.length) continue;
    last = x;
    const z = [row[0]];
    for (const q of [row[row.length - 1], ...row]) if (z.every((o) => Math.abs(o - q) >= APART)) z.push(q);
    rows.push({ x, y: y / row.length, z });
  }
  // A cab: so much of its length has a roof that much over the seats, as wide as two people.
  let roof = 0;
  if (rows.length) {
    for (let i = 0; i < m.nx; i++) {
      let wide = 0;
      for (let k = 0; k < m.nz; k++) if (m.y[i * m.nz + k] >= low + CAB_UP) wide += m.cell;
      if (wide >= CAB_WIDE) roof += m.cell;
    }
  }
  const cab = roof >= CAB_LONG ? (gunned ? 1 : 2) : 0;
  // How far the floor goes on evenly, to the front and to the back of a row.
  const floor = (r: { x: number; y: number; z: number[] }) => {
    let long = m.cell;
    for (const way of [-1, 1]) for (let x = r.x + way * m.cell; Math.abs(topAt(m, x, r.z[0]) - r.y) <= EVEN; x += way * m.cell) long += m.cell;
    return long;
  };
  const bed = cab ? rows.filter((a) => rows.some((b) => b !== a && Math.abs(a.x - b.x) <= NEXT && Math.abs(a.y - b.y) <= EVEN) || floor(a) >= SHORT_BED) : rows;
  const at = (from: number, to: number) => bed.flatMap((r) => r.z.slice(from, to).map((z) => [r.x, z] as const));
  // One place alone is no bed, no boat and no jeep: something flat on what is closed.
  return bed.length > 1 || (bed[0]?.z.length ?? 0) > 1 ? { cab, open: [...at(0, 2), ...at(2, 9)] } : NO_SEATS;
}
