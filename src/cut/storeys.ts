/**
 * The storeys of a place, bottom to top: named by the level where its file does, else guessed from where people's feet
 * are - heaps of heights a storey apart, with little between them, that lie over each other. Worked out once a table,
 * off the frame path. Hills make heaps too, but not above one another: open ground has no storeys.
 */

import type { Dataset } from '../state/types';
import { addHeight, closeHeights, emptyHeights, type HeightCounts } from './heights';

export interface Storey {
  /** The height the storey's floor is at, world units: just under the feet on it. */
  floor: number;
  /** Where the next one starts; past the world for the top one. */
  top: number;
  /** Where the map is cut to look into it, under its ceiling. */
  mapTop: number;
  /** The name on the button: `B`, `1`, `2`. */
  short: string;
  /** The level's own name for it; none: said by its number. */
  name?: string;
  /** Read from the data, not from the level. */
  guessed: boolean;
}

/** Floors at least this far apart, metres. */
export const STOREY_M = 2.2;
/** Heaps with more than this share of the smaller one between them are one storey with steps in it. */
const DIP = 0.5;
/** A heap with less than this share of the rows is a roof climbed or a ledge. */
const LEAST = 0.02;
/** How far under a heap's most used height its lowest feet can be, metres, and the least they weigh against it. */
const FEET_SPREAD_M = 1.2;
const LOWEST = 0.04;
/**
 * Two heaps are storeys where at least this share of the smaller one's ground has the other above or below it; less,
 * and they are one storey in two parts (a landing, a yard at another height). On nine CS2 maps and Rainbow Six
 * Clubhouse this tells Nuke's three and Clubhouse's four and leaves Dust II, Ancient, Anubis and Overpass open.
 */
const OVER = 0.3;
/** Metres a side of the squares that share is counted in. */
const CELL_M = 1.5;
/** Rows this near a heap's feet stand on that floor, metres; the ones between are on stairs or in the air. */
const NEAR_M = 0.6;
/** How far under its feet a storey's floor is put, metres. */
const UNDER_FEET_M = 0.2;
/** Metres over the floor the map is cut: over a standing head, under the ceiling. */
const EYES_M = 2.2;
/** No more storeys than the ruler can hold. */
const MOST = 8;
const ROWS = 120_000;

/** The heaps of a height count, low to high: the height most of their feet are at, and their lowest. */
export function heaps(h: HeightCounts, unitsPerMetre: number): { feet: number; from: number; rows: number }[] {
  const n = h.counts.length;
  if (!h.total || n < 3) return [];
  const v = new Float64Array(n);
  // Two bins either side: a crouch and a step are not a dip.
  for (let k = 0; k < n; k++) v[k] = ((h.counts[k - 2] ?? 0) + 2 * (h.counts[k - 1] ?? 0) + 3 * h.counts[k] + 2 * (h.counts[k + 1] ?? 0) + (h.counts[k + 2] ?? 0)) / 9;
  const apart = (STOREY_M * unitsPerMetre) / h.bin;
  const order: number[] = [];
  for (let k = 0; k < n; k++) if (v[k] > 0 && v[k] >= (v[k - 1] ?? 0) && v[k] > (v[k + 1] ?? 0)) order.push(k);
  order.sort((a, b) => v[b] - v[a]);
  const taken: number[] = [];
  for (const k of order) {
    if (taken.length >= MOST) break;
    const ok = taken.every((t) => {
      if (Math.abs(t - k) < apart) return false;
      let dip = Infinity;
      for (let j = Math.min(t, k); j <= Math.max(t, k); j++) dip = Math.min(dip, v[j]);
      return dip < DIP * Math.min(v[t], v[k]);
    });
    if (ok) taken.push(k);
  }
  taken.sort((a, b) => a - b);
  const reach = Math.round((FEET_SPREAD_M * unitsPerMetre) / h.bin);
  const out = taken.map((k) => {
    // Its lowest feet: a storey's rooms are not all at one height.
    let from = k;
    while (from > 0 && k - from < reach && v[from - 1] >= LOWEST * v[k] && v[from - 1] <= v[from] * 1.5) from--;
    let rows = 0;
    for (let j = Math.max(0, k - reach); j <= Math.min(n - 1, k + reach); j++) rows += h.counts[j];
    return { feet: h.from + (k + 0.5) * h.bin, from: h.from + from * h.bin, rows };
  });
  return out.filter((x) => x.rows >= LEAST * h.total);
}

/** Storeys from heaps that lie over each other; none for open ground. */
export function guessStoreys(d: Pick<Dataset, 'px' | 'py' | 'pz' | 'count' | 'bounds'>, unitsPerMetre: number): Storey[] {
  const u = unitsPerMetre;
  if (!d.count) return [];
  const step = Math.max(1, Math.floor(d.count / ROWS));
  const h = emptyHeights(d.bounds.minY, d.bounds.maxY, u);
  for (let i = 0; i < d.count; i += step) if (Number.isFinite(d.py[i])) addHeight(h, d.py[i]);
  closeHeights(h);
  const list = heaps(h, u);
  if (list.length < 2) return [];
  // Where each heap is on the ground.
  const cell = CELL_M * u;
  const key = (x: number, z: number) => Math.floor(x / cell) * 73_856_093 + Math.floor(z / cell);
  const cells = (xs: typeof list): Map<number, number>[] => {
    const out = xs.map(() => new Map<number, number>());
    for (let i = 0; i < d.count; i += step) {
      const y = d.py[i];
      let k = -1;
      for (let j = 0; j < xs.length; j++) if (Math.abs(y - xs[j].feet) < NEAR_M * u) k = j;
      if (k >= 0) {
        const c = key(d.px[i], d.pz[i]);
        out[k].set(c, (out[k].get(c) ?? 0) + 1);
      }
    }
    return out;
  };
  const at = cells(list);
  const over = (a: Map<number, number>, b: Map<number, number>): number => {
    const [s, l] = a.size < b.size ? [a, b] : [b, a];
    let n = 0;
    for (const c of s.keys()) if (l.has(c)) n++;
    return s.size ? n / s.size : 0;
  };
  // Low to high: a heap with little of the ones below it under it is a part of theirs.
  const groups: { floor: number; high: number; cells: Map<number, number> }[] = [];
  list.forEach((x, i) => {
    const g = groups[groups.length - 1];
    if (!g || over(g.cells, at[i]) >= OVER) {
      groups.push({ floor: x.from - UNDER_FEET_M * u, high: x.feet, cells: new Map(at[i]) });
      return;
    }
    g.high = x.feet;
    for (const c of at[i].keys()) g.cells.set(c, 1);
  });
  if (groups.length < 2) return [];
  return storeysAt(groups, u).map((s) => ({ ...s, guessed: true }));
}

/** Storeys with floors at these heights, low to high; the names as given, `high` where a part of one lies higher. */
export function storeysAt(floors: { floor: number; high?: number; name?: string; short?: string }[], unitsPerMetre: number): Storey[] {
  const list = [...floors].filter((f) => Number.isFinite(f.floor)).sort((a, b) => a.floor - b.floor).slice(0, MOST);
  return list.map((f, i) => {
    const top = list[i + 1]?.floor ?? Infinity;
    return {
      floor: f.floor,
      top,
      mapTop: Math.min((f.high ?? f.floor) + EYES_M * unitsPerMetre, top - 0.3 * unitsPerMetre),
      short: f.short ?? String(i + 1),
      ...(f.name ? { name: f.name } : {}),
      guessed: false,
    };
  });
}

/** The storey a height is on; the lowest for one below them all; -1 without storeys. */
export function storeyAt(list: readonly Storey[], y: number): number {
  let k = list.length ? 0 : -1;
  for (let i = 0; i < list.length; i++) if (y >= list[i].floor) k = i;
  return k;
}

/** The storey a game's own place name starts with: "1F Kitchen", "B Church", "2F Gym" (Rainbow Six callouts). */
export function floorOfPlace(place: string): string | null {
  const m = /^(SB|B|RF|\d+F)\b/.exec(place);
  return !m ? null : m[1] === 'SB' ? 'B2' : m[1] === 'RF' ? 'R' : m[1] === 'B' ? 'B' : m[1].slice(0, -1);
}

/**
 * Storeys called what the game calls them, where enough of the rows on each say so by their place names. A top storey
 * over the named ones without a name of its own is the roof. Two storeys of one name, or one with none: left as guessed.
 */
export function nameStoreys(list: Storey[], d: Pick<Dataset, 'py' | 'count'>, place: ArrayLike<number>, places: readonly string[]): Storey[] {
  if (!list.length) return list;
  const floors = places.map(floorOfPlace);
  if (!floors.some(Boolean)) return list;
  const votes = list.map(() => new Map<string, number>());
  const rows = list.map(() => 0);
  const step = Math.max(1, Math.floor(d.count / ROWS));
  for (let i = 0; i < d.count; i += step) {
    const k = storeyAt(list, d.py[i]);
    if (!places[Math.trunc(place[i])]) continue;
    rows[k]++;
    const f = floors[Math.trunc(place[i])];
    if (f) votes[k].set(f, (votes[k].get(f) ?? 0) + 1);
  }
  const names = votes.map((v, k) => {
    let best: string | null = null;
    for (const [f, n] of v) if (n >= rows[k] * 0.2 && (best === null || n > v.get(best)!)) best = f;
    return best;
  });
  const top = names.length - 1;
  if (names[top] === null && top > 0 && names[top - 1] !== null) names[top] = 'R';
  if (names.some((n) => n === null) || new Set(names).size !== names.length) return list;
  return list.map((s, k) => ({ ...s, short: names[k]!, guessed: false }));
}
