/**
 * Where most of something happens, as a few places with their counts: the
 * answer to "where?" for whoever cannot see the heat map. A 64 by 64 grid of
 * the rows the view shows; a place is a cell with its neighbours, the fullest
 * first, and no cell is in two of them.
 */

import { CANON } from '../data/canonical';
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

export function* placesSteps(ds: Dataset, scope: CompareScope, of: PlaceOf, most: number): SliceJob<{ total: number; places: BusyPlace[] }> {
  const { minX, maxX, minZ, maxZ } = ds.bounds;
  const cell = Math.max(maxX - minX, maxZ - minZ, 1e-6) / SIDE;
  const event = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const want = of === 'rows' ? null : (event?.categories?.indexOf(of === 'kills' ? 'kill' : 'death') ?? -1);
  const count = new Float64Array(SIDE * SIDE);
  const sumX = new Float64Array(SIDE * SIDE);
  const sumZ = new Float64Array(SIDE * SIDE);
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
  let total = 0;
  if (want !== -1)
    for (let i = 0; i < ds.count; i++) {
      if (i % STEP === STEP - 1) yield;
      if (want !== null && event!.data[i] !== want) continue;
      const x = ds.px[i];
      const z = ds.pz[i];
      if (!Number.isFinite(x) || !Number.isFinite(z) || !rowShown(scope, c, i)) continue;
      const k = Math.min(SIDE - 1, Math.max(0, Math.floor((z - minZ) / cell))) * SIDE + Math.min(SIDE - 1, Math.max(0, Math.floor((x - minX) / cell)));
      count[k]++;
      sumX[k] += x;
      sumZ[k] += z;
      total++;
    }
  yield FRESH;
  const places: BusyPlace[] = [];
  while (places.length < most) {
    let best = 0;
    let at = -1;
    for (let k = 0; k < count.length; k++) {
      if (!count[k]) continue;
      const n = around(k).reduce((s, q) => s + count[q], 0);
      if (n > best) {
        best = n;
        at = k;
      }
    }
    if (at < 0) break;
    const cells = around(at);
    places.push({ x: cells.reduce((s, q) => s + sumX[q], 0) / best, z: cells.reduce((s, q) => s + sumZ[q], 0) / best, radius: cell * 1.7, count: best });
    for (const q of cells) count[q] = sumX[q] = sumZ[q] = 0;
    yield;
  }
  return { total, places };
}

function around(k: number): number[] {
  const x = k % SIDE;
  const z = (k - x) / SIDE;
  const out: number[] = [];
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < SIDE && z + dz >= 0 && z + dz < SIDE) out.push((z + dz) * SIDE + x + dx);
  return out;
}
