/**
 * Where most of something happens, as a few places with their counts: the
 * answer to "where?" for whoever cannot see the heat map. A grid over the rows
 * the view shows, 64 cells across the ground nine tenths of them are on: a
 * plane far out does not make one place of a whole village. A place is a cell
 * with its neighbours, the fullest first, and no cell is in two of them.
 */

import { CANON } from '../data/canonical';
import { rowReader } from '../data/packed';
import { FRESH, type SliceJob } from '../data/slices';
import { filterColumnData } from '../render/filterTables';
import type { Dataset } from '../state/types';
import { rowShown, type CompareChunk, type CompareScope } from '../volumes/compare';

export type PlaceOf = 'rows' | 'kills' | 'deaths';

export interface BusyPlace {
  x: number;
  z: number;
  radius: number;
  count: number;
}

const SIDE = 64;
const STEP = 1 << 16;
/** Rows looked at for how much ground they cover, at most twice as many; the part of them left out at each end. */
const LOOK = 4096;
const EDGE = 0.05;
/** Cells a side of the whole ground at most: a key is one whole number. */
const MOST_CELLS = 1 << 20;

export function* placesSteps(ds: Dataset, scope: CompareScope, of: PlaceOf, most: number): SliceJob<{ total: number; places: BusyPlace[] }> {
  const { minX, maxX, minZ, maxZ } = ds.bounds;
  const event = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const want = of === 'rows' ? null : (event?.categories?.indexOf(of === 'kills' ? 'kill' : 'death') ?? -1);
  const c: CompareChunk = {
    n: ds.count,
    px: ds.px,
    py: ds.py,
    pz: ds.pz,
    time: ds.time ?? null,
    life: ds.lifetime ?? null,
    person: null,
    team: ds.teamId ?? null,
    session: ds.sessionId ?? null,
    event: null,
    actor: null,
    cls: null,
    dir: null,
    filt: scope.filters.map((f) => filterColumnData(ds, f.column) as ArrayLike<number> | null),
  };
  const kind = want !== null && want !== -1 ? rowReader(event!) : null;
  function* each(take: (x: number, z: number) => void): Generator<undefined, void, void> {
    if (want === -1) return;
    for (let i = 0; i < ds.count; i++) {
      if (i % STEP === STEP - 1) yield;
      if (kind && kind(i) !== want) continue;
      const x = ds.px[i];
      const z = ds.pz[i];
      if (Number.isFinite(x) && Number.isFinite(z) && rowShown(scope, c, i)) take(x, z);
    }
  }
  // How much ground they are on: every so many-th of them, evenly.
  let xs: number[] = [];
  let zs: number[] = [];
  let every = 1;
  let total = 0;
  yield* each((x, z) => {
    if (total++ % every) return;
    xs.push(x);
    zs.push(z);
    if (xs.length < 2 * LOOK) return;
    every *= 2;
    xs = xs.filter((_, i) => i % 2 === 0);
    zs = zs.filter((_, i) => i % 2 === 0);
  });
  const spread = (v: number[]) => {
    v.sort((a, b) => a - b);
    return v.length ? v[Math.ceil((1 - EDGE) * (v.length - 1))] - v[Math.floor(EDGE * (v.length - 1))] : 0;
  };
  const whole = Math.max(maxX - minX, maxZ - minZ, 1e-6);
  const cell = Math.max((Math.max(spread(xs), spread(zs)) || whole) / SIDE, whole / MOST_CELLS);
  const cells = new Map<number, { count: number; x: number; z: number }>();
  const W = 2 * MOST_CELLS;
  yield* each((x, z) => {
    const k = (Math.floor((z - minZ) / cell) + 1) * W + Math.floor((x - minX) / cell) + 1;
    const q = cells.get(k);
    if (q) {
      q.count++;
      q.x += x;
      q.z += z;
    } else cells.set(k, { count: 1, x, z });
  });
  yield FRESH;
  const places: BusyPlace[] = [];
  while (places.length < most) {
    let best = 0;
    let at = -1;
    for (const k of cells.keys()) {
      let n = 0;
      for (let dz = -W; dz <= W; dz += W) for (let dx = -1; dx <= 1; dx++) n += cells.get(k + dz + dx)?.count ?? 0;
      if (n > best) {
        best = n;
        at = k;
      }
    }
    if (at < 0) break;
    const p = { x: 0, z: 0, radius: cell * 1.7, count: best };
    for (let dz = -W; dz <= W; dz += W)
      for (let dx = -1; dx <= 1; dx++) {
        const q = cells.get(at + dz + dx);
        if (!q) continue;
        p.x += q.x / best;
        p.z += q.z / best;
        cells.delete(at + dz + dx);
      }
    places.push(p);
    yield;
  }
  return { total, places };
}
