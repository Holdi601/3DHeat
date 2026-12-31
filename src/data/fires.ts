/**
 * Fires on things: from the moment the data says a part of a unit caught
 * fire until it is out, with where on the unit it burns, so the fire layer
 * (`figures/fires.ts`) can draw flames and smoke on it, a wreck's too.
 *
 * What says so, in any dataset: an event row at the thing whose label is
 * `fire_on` (or `burning`, `on_fire`; never a bare `fire`, a gun firing) and the matching `fire_off`
 * (`extinguished`, `fire_out`) - by a `fireId` column where there is one,
 * else the oldest fire still burning. Where the fire is: `fireLocalX/Y/Z`, in
 * the thing's own frame (forward, up, right; metres), as War Thunder's
 * converter writes them; NaN where the data does not say. A fire never put
 * out burns until the thing's last row. Not gun bursts: War Thunder's
 * `fire_start` / `fire_stop` are a gun firing, and are not read here.
 *
 * Flooding the same way, kept apart from fires (its own spans, flagged
 * `flood`, drawn as water, never as flames): `flood_on` / `flood_off`
 * (`flooding_on`, `flooding_off`), paired by `floodId`, placed by
 * `floodLocalX/Y/Z` (World of Warships, heat3d-wows 0.11).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { personRowsSteps } from './flight';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from './slices';
import { cell, rowReader } from './packed';
import { ANY_MATCH, matchIdsOf } from './matchRows';

/**
 * A fire starts. Not a bare `fire`: that is a gun firing in most data (Squad's demos, the synthetic matches, the
 * canonical event kinds, `data/canonical.ts`), and read as a fire every unit that shot burned to the end of its track.
 */
export const FIRE_ON = /^(fire_on|on_fire|burning|catch_fire|fire_started)$/i;
export const FIRE_OFF = /^(fire_off|fire_out|extinguished)$/i;
export const FLOOD_ON = /^(flood_on|flooding_on|flooding|flood)$/i;
export const FLOOD_OFF = /^(flood_off|flooding_off|flood_out)$/i;

/** What burns, for where a fire with no place of its own is drawn and how big. */
export const FireBody = { Ground: 0, Air: 1, Ship: 2 } as const;
export type FireBody = (typeof FireBody)[keyof typeof FireBody];

export interface Fires {
  /** How many spans; each array below has one entry (local: three) per span, sorted by `from`. */
  count: number;
  person: Int32Array;
  /** The match it burns in (`matchRows.ts`), `ANY_MATCH` where the data is one: loaded together they run on one clock. */
  match: Int32Array;
  from: Float64Array;
  to: Float64Array;
  /** Where on the thing (forward, up, right; metres), NaN for not said. */
  local: Float32Array;
  body: Uint8Array;
  /** 1 where the span is flooding, not a fire. */
  flood: Uint8Array;
  /** The part burning or flooding, as the data names it (`firePart` / `floodPart`: a War Thunder module, a World of Warships zone); index into `parts`, -1 not said. */
  part: Int32Array;
  parts: string[];
  /** The game's zone number where the part is a numbered zone (`fire zone 2`), else 0; and the most zones seen per kind (fire, flood). */
  zone: Uint8Array;
  zones: [number, number];
  /** The longest span, seconds: how far back from a time a burning span can start. */
  longest: number;
}

const NONE: Fires = { count: 0, person: new Int32Array(0), match: new Int32Array(0), from: new Float64Array(0), to: new Float64Array(0), local: new Float32Array(0), body: new Uint8Array(0), flood: new Uint8Array(0), part: new Int32Array(0), parts: [], zone: new Uint8Array(0), zones: [0, 0], longest: 0 };

/** A numbered zone's number in a part's name (`fire zone 3`, `flood zone 1`, `zone 2`), else 0. */
export function zoneOf(part: string): number {
  const m = /^(?:(?:fire|flood(?:ing)?)[ _-]?)?zone[ _-]?(\d{1,3})$/i.exec(part.trim());
  return m ? Math.min(255, Number(m[1])) : 0;
}
const cache = new WeakMap<Dataset, Fires>();

function named(d: Dataset, re: RegExp, kind: 'number' | 'category'): AttributeColumn | null {
  return d.attrs.find((a) => a.kind === kind && re.test(a.name.trim())) ?? null;
}

/** What a unit is, for its fires and hit marks: by its kind's words, ground where none fit. */
export function bodyOf(label: string): FireBody {
  if (/ship|boat|destroyer|cruiser|frigate|naval|carrier|submarine/i.test(label)) return FireBody.Ship;
  if (/air|plane|fighter|bomber|heli/i.test(label)) return FireBody.Air;
  return FireBody.Ground;
}

/** Every fire in the data (`Fires`). Worked out once a dataset. */
export function firesOf(d: Dataset): Fires {
  const hit = cache.get(d);
  if (hit) return hit;
  const g = firesSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

const jobs = new WeakMap<Dataset, SliceJob<Fires>>();

/**
 * The fires for drawing this frame: worked out within the frame's share of
 * time (`data/slices.ts`), none meanwhile. Worked out whole in the first
 * frame that drew them, a battle's took a tenth of a second.
 */
export function firesSoon(d: Dataset): Fires {
  const hit = cache.get(d);
  if (hit) return hit;
  if (sliceLeft() <= 0) {
    markSlicePending();
    return NONE;
  }
  let g = jobs.get(d);
  if (!g) jobs.set(d, (g = firesSteps(d)));
  const r = runSlice(g);
  if (!r) {
    markSlicePending();
    return NONE;
  }
  jobs.delete(d);
  return r.value;
}

/** `firesOf` in steps of about a millisecond, for work spread over frames or idle time. */
export function* firesSteps(d: Dataset): SliceJob<Fires> {
  const again = cache.get(d);
  if (again) return again;
  const ev = named(d, /^events?$/i, 'category');
  const idx = yield* personRowsSteps(d);
  const time = d.time;
  // 1 a fire starts, 2 a flooding starts; -1, -2 they end.
  const what = ev ? ev.categories!.map((c) => (FIRE_ON.test(c.trim()) ? 1 : FLOOD_ON.test(c.trim()) ? 2 : FIRE_OFF.test(c.trim()) ? -1 : FLOOD_OFF.test(c.trim()) ? -2 : 0)) : null;
  if (!ev || !idx || !time || !what || !what.some((w) => w > 0)) {
    cache.set(d, NONE);
    return NONE;
  }
  const ids = rowReader(ev);
  const kind = named(d, /^(kind|type|class)$/i, 'category');
  // Per kind (fire, flood): the id column pairing a start with its end, and where it is on the thing.
  const cols = ['fire', 'flood'].map((w) => ({
    id: named(d, new RegExp(`^${w}_?id$`, 'i'), 'category') ?? named(d, new RegExp(`^${w}_?id$`, 'i'), 'number'),
    lx: named(d, new RegExp(`^${w}_?local_?x$`, 'i'), 'number'),
    ly: named(d, new RegExp(`^${w}_?local_?y$`, 'i'), 'number'),
    lz: named(d, new RegExp(`^${w}_?local_?z$`, 'i'), 'number'),
    part: named(d, new RegExp(`^${w}_?part$`, 'i'), 'category'),
  }));
  const parts: string[] = [];
  const partIds = new Map<string, number>();
  const P: number[] = [];
  const M: number[] = [];
  const F: number[] = [];
  const T: number[] = [];
  const L: number[] = [];
  const B: number[] = [];
  const W: number[] = [];
  const Q: number[] = [];
  const persons = Math.max(1, d.personLabels.length);
  // Per person: the spans still burning, by fire id (-1 none), oldest first.
  const open: { id: number; k: number; flood: boolean; match: number }[] = [];
  const matchAt = matchIdsOf(d).at;
  let since = 0;
  for (let p = 0; p < persons; p++) {
    open.length = 0;
    const a = idx.start[p];
    const b = idx.start[p + 1];
    if (a === b) continue;
    for (let k = a; k < b; k++) {
      // Rows a step, not people: one person can be millions of rows (`deaths.ts`).
      if (++since > 1 << 15) {
        since = 0;
        yield;
      }
      const r = idx.rows[k];
      const w = what[ids(r)];
      if (!w) continue;
      const flood = w === 2 || w === -2;
      const match = matchAt(r);
      const c = cols[flood ? 1 : 0];
      const fid = c.id ? cell(c.id, r) : -1;
      if (w > 0) {
        const n = P.length;
        P.push(p);
        M.push(match);
        F.push(time[r]);
        T.push(Infinity);
        const x = c.lx ? cell(c.lx, r) : NaN;
        const y = c.ly ? cell(c.ly, r) : NaN;
        const z = c.lz ? cell(c.lz, r) : NaN;
        L.push(x, y, z);
        B.push(kind ? bodyOf(kind.categories![cell(kind, r)] ?? '') : flood ? FireBody.Ship : FireBody.Ground);
        W.push(flood ? 1 : 0);
        const name = c.part ? (c.part.categories![cell(c.part, r)] ?? '').trim() : '';
        let q = -1;
        if (name) {
          q = partIds.get(name) ?? -1;
          if (q < 0) {
            q = parts.length;
            parts.push(name);
            partIds.set(name, q);
          }
        }
        Q.push(q);
        open.push({ id: fid, k: n, flood, match });
      } else {
        // The span of the same kind it ends: by its id where the data has one, else the oldest.
        let j = c.id ? open.findIndex((o) => o.flood === flood && o.match === match && o.id === fid) : -1;
        if (j < 0) j = open.findIndex((o) => o.flood === flood && o.match === match);
        if (j >= 0) {
          T[open[j].k] = time[r];
          open.splice(j, 1);
        }
      }
    }
    // Still burning: to the thing's last row in that match.
    for (let k = b - 1; k >= a && open.length; k--) {
      const m = matchAt(idx.rows[k]);
      for (let i = open.length - 1; i >= 0; i--) {
        if (open[i].match !== m) continue;
        T[open[i].k] = time[idx.rows[k]];
        open.splice(i, 1);
      }
    }
  }
  if (!P.length) {
    cache.set(d, NONE);
    return NONE;
  }
  const order = P.map((_, i) => i).sort((i, j) => F[i] - F[j]);
  const n = order.length;
  const out: Fires = {
    count: n,
    person: Int32Array.from(order, (i) => P[i]),
    match: Int32Array.from(order, (i) => M[i]),
    from: Float64Array.from(order, (i) => F[i]),
    to: Float64Array.from(order, (i) => Math.max(F[i], T[i])),
    local: new Float32Array(n * 3),
    body: Uint8Array.from(order, (i) => B[i]),
    flood: Uint8Array.from(order, (i) => W[i]),
    part: Int32Array.from(order, (i) => Q[i]),
    parts,
    zone: Uint8Array.from(order, (i) => (Q[i] >= 0 ? zoneOf(parts[Q[i]]) : 0)),
    zones: [0, 0],
    longest: 0,
  };
  for (let k = 0; k < n; k++) out.zones[out.flood[k]] = Math.max(out.zones[out.flood[k]], out.zone[k]);
  order.forEach((i, k) => {
    out.local[k * 3] = L[i * 3];
    out.local[k * 3 + 1] = L[i * 3 + 1];
    out.local[k * 3 + 2] = L[i * 3 + 2];
    out.longest = Math.max(out.longest, out.to[k] - out.from[k]);
  });
  cache.set(d, out);
  return out;
}

/**
 * The spans burning at `t`: calls `visit(k)` for each, newest first, at
 * most `limit` of them; returns how many it visited. No allocation: the
 * spans are sorted by start, so only those started within `longest` seconds
 * before `t` are looked at.
 */
export function burningAt(f: Fires, t: number, limit: number, visit: (k: number) => boolean | void): number {
  if (!f.count) return 0;
  // The first span starting after t.
  let lo = 0;
  let hi = f.count;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (f.from[m] <= t) lo = m + 1;
    else hi = m;
  }
  let n = 0;
  const since = t - f.longest;
  for (let k = lo - 1; k >= 0 && f.from[k] >= since && n < limit; k--) {
    if (t < f.to[k] && visit(k) !== false) n++;
  }
  return n;
}

/** What burns and floods on one unit at a time: each span's part name ('' not said), fires and floods apart. */
export interface BurningOn {
  fires: string[];
  floods: string[];
}

/** Whether a span is of `match`; `ANY_MATCH`: of any. */
export const burnsIn = (f: Fires, k: number, match: number): boolean => match === ANY_MATCH || f.match[k] === ANY_MATCH || f.match[k] === match;

/** The fires and floods on `person` at `t` of a match (`burningOn`), each by its part's name. */
export function burningOn(f: Fires, person: number, t: number, out: BurningOn = { fires: [], floods: [] }, match = ANY_MATCH): BurningOn {
  out.fires.length = 0;
  out.floods.length = 0;
  burningAt(f, t, Infinity, (k) => {
    if (f.person[k] !== person || !burnsIn(f, k, match)) return false;
    (f.flood[k] ? out.floods : out.fires).push(f.part[k] >= 0 ? f.parts[f.part[k]] : '');
  });
  for (const l of [out.fires, out.floods]) l.reverse();
  return out;
}

/** How many fires and floods burn at `t` over every unit of a match. */
export function burningCount(f: Fires, t: number, match = ANY_MATCH): { fires: number; floods: number } {
  let fires = 0, floods = 0;
  burningAt(f, t, Infinity, (k) => {
    if (!burnsIn(f, k, match)) return;
    if (f.flood[k]) floods++;
    else fires++;
  });
  return { fires, floods };
}
