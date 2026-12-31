/**
 * Moving a vehicle's hits onto its figure.
 *
 * A game sends a hit point in its own model's frame, whose origin is where
 * the game put it - War Thunder's Me 264 has it some 5 m ahead of the
 * middle, near the wing's leading edge - while a figure is built round the
 * middle of its box. The figure's shape is near enough the real one; its
 * origin is not. So each vehicle's hits are moved, all by the same amount,
 * to where they lie best on the figure's surface: the translation that
 * brings the most of them nearest the surface (a registration, translation
 * only, over a distance field of the figure), searched over a box a third of
 * the figure each way, and only when there are enough hits to say.
 */

import type { Vec3 } from '../race/geometry';
import type { Template } from '../figures/kit';
import { heatMeshSteps, whole, type Steps } from './surface';
import { markSlicePending, runSlice, sliceLeft } from '../data/slices';
import { vehicleWorkDone } from '../state/vehicleStore';
import { hitWith } from './hitStore';

/** Fewer hits than this say too little about where the figure is: they are not moved. */
export const FIT_MIN_HITS = 12;

/** Distances to a figure's surface on a grid of cells round it, capped. */
export interface DistanceField {
  min: Vec3;
  cell: number;
  nx: number;
  ny: number;
  nz: number;
  /** Distance from each cell's centre to the nearest surface point, at most `cap`. */
  d: Float32Array;
  cap: number;
}

/** The field round a template: cells a hundredth of its size, a margin of a third of it, distances capped at `cap` cells. */
export function distanceField(t: Template, capCells = 5): DistanceField {
  return whole(fieldSteps(t, capCells));
}

function* fieldSteps(t: Template, capCells = 5): Steps<DistanceField> {
  const mesh = yield* heatMeshSteps(t, 12_000, 12);
  const size = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1);
  const cell = size / 100;
  const pad = size / 3 + capCells * cell;
  const min: Vec3 = [t.min[0] - pad, t.min[1] - pad, t.min[2] - pad];
  const nx = Math.ceil((t.max[0] - t.min[0] + 2 * pad) / cell) + 1;
  const ny = Math.ceil((t.max[1] - t.min[1] + 2 * pad) / cell) + 1;
  const nz = Math.ceil((t.max[2] - t.min[2] + 2 * pad) / cell) + 1;
  const cap = capCells * cell;
  const d = new Float32Array(nx * ny * nz).fill(cap);
  const r = capCells;
  // One surface point a cell is enough at this resolution: the many vertices of the cut mesh in one cell add nothing.
  const seen = new Uint8Array(nx * ny * nz);
  let filled = 0;
  for (let v = 0; v < mesh.count; v++) {
    const px = mesh.pos[v * 3], py = mesh.pos[v * 3 + 1], pz = mesh.pos[v * 3 + 2];
    const ci = Math.floor((px - min[0]) / cell), cj = Math.floor((py - min[1]) / cell), ck = Math.floor((pz - min[2]) / cell);
    const own = (ci * ny + cj) * nz + ck;
    if (seen[own]) continue;
    seen[own] = 1;
    if (++filled % 32 === 0) yield;
    for (let i = Math.max(0, ci - r); i <= Math.min(nx - 1, ci + r); i++) {
      const dx = min[0] + (i + 0.5) * cell - px;
      for (let j = Math.max(0, cj - r); j <= Math.min(ny - 1, cj + r); j++) {
        const dy = min[1] + (j + 0.5) * cell - py;
        for (let k = Math.max(0, ck - r); k <= Math.min(nz - 1, ck + r); k++) {
          const dz = min[2] + (k + 0.5) * cell - pz;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const o = (i * ny + j) * nz + k;
          if (dist < d[o]) d[o] = dist;
        }
      }
    }
  }
  return { min, cell, nx, ny, nz, d, cap };
}

/** The field's distance at a point: the nearest cell's, `cap` outside the field. */
export function distanceAt(f: DistanceField, x: number, y: number, z: number): number {
  const i = Math.floor((x - f.min[0]) / f.cell), j = Math.floor((y - f.min[1]) / f.cell), k = Math.floor((z - f.min[2]) / f.cell);
  if (i < 0 || j < 0 || k < 0 || i >= f.nx || j >= f.ny || k >= f.nz) return f.cap;
  return f.d[(i * f.ny + j) * f.nz + k];
}

/**
 * The translation that puts `points` nearest the surface: the mean capped
 * distance, least, over offsets up to a third of the figure along its length
 * and height and a tenth across (a figure is symmetric; a hit cloud seldom
 * says much side to side), first coarsely, then finely round the best. A
 * small cost on the offset's length keeps it at zero when nothing is gained.
 */
export function fitOffset(t: Template, field: DistanceField, points: Vec3[]): Vec3 {
  return whole(fitSteps(t, field, points));
}

function* fitSteps(t: Template, field: DistanceField, points: Vec3[]): Steps<Vec3> {
  if (points.length < FIT_MIN_HITS) return [0, 0, 0];
  // At most a few hundred, spread over the set.
  const step = Math.max(1, Math.floor(points.length / 400));
  const pts = points.filter((_, i) => i % step === 0);
  const ext: Vec3 = [t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]];
  const reach: Vec3 = [ext[0] / 3, ext[1] / 3, ext[2] / 10];
  const penalty = 0.02;
  const score = (ox: number, oy: number, oz: number) => {
    let s = 0;
    for (const p of pts) s += distanceAt(field, p[0] + ox, p[1] + oy, p[2] + oz);
    return s / pts.length / field.cap + penalty * Math.hypot(ox / ext[0], oy / Math.max(ext[1], 0.1), oz / Math.max(ext[2], 0.1)) * 10;
  };
  let best: Vec3 = [0, 0, 0];
  let bestScore = score(0, 0, 0);
  const search = function* (centre: Vec3, half: Vec3, n: number): Steps<void> {
    const c0 = centre;
    for (let a = -n; a <= n; a++) {
      yield;
      for (let b = -n; b <= n; b++)
        for (let c = -Math.min(n, 2); c <= Math.min(n, 2); c++) {
          const o: Vec3 = [c0[0] + (half[0] * a) / n, c0[1] + (half[1] * b) / n, c0[2] + (half[2] * c) / Math.min(n, 2)];
          const sc = score(o[0], o[1], o[2]);
          if (sc < bestScore - 1e-9) {
            bestScore = sc;
            best = o;
          }
        }
    }
  };
  yield* search([0, 0, 0], reach, 12);
  const fine: Vec3 = [reach[0] / 12, reach[1] / 12, reach[2] / 2];
  yield* search(best, fine, 4);
  return best.map((v) => Math.round(v * 100) / 100) as Vec3;
}

const fields = new WeakMap<Template, DistanceField>();
const offsets = new WeakMap<Template, WeakMap<object, Vec3>>();

/** `fitOffset` for a figure and a vehicle's hits (the array, as kept by the view), once. */
export function offsetFor(t: Template, hits: { local: Vec3 | null }[]): Vec3 {
  return offsets.get(t)?.get(hits) ?? whole(offsetSteps(t, hits));
}

function* offsetSteps(t: Template, hits: { local: Vec3 | null }[]): Steps<Vec3> {
  const pts = hits.map((h) => h.local).filter((p): p is Vec3 => p !== null);
  let o: Vec3 = [0, 0, 0];
  if (pts.length >= FIT_MIN_HITS) o = yield* fitSteps(t, yield* fieldOf(t), pts);
  let byHits = offsets.get(t);
  if (!byHits) offsets.set(t, (byHits = new WeakMap()));
  const had = byHits.get(hits);
  if (had) return had;
  byHits.set(hits, o);
  return o;
}

/** A template's field, made once. */
function* fieldOf(t: Template): Steps<DistanceField> {
  let f = fields.get(t);
  if (!f) fields.set(t, (f = yield* fieldSteps(t)));
  return f;
}

/** The one job under way: another vehicle's is dropped when that is no longer the one shown. */
let job: { t: Template; hits: object; g: Steps<Vec3> } | null = null;

/** Lets go of the job under way and the vehicle's hits in it. */
export function releaseFit(): void {
  job = null;
}

/** `offsetFor` within the frame's share of time (`data/slices.ts`): null while it is worked out (a tenth of a second whole). */
export function offsetSoon(t: Template, hits: { local: Vec3 | null }[]): Vec3 | null {
  const had = offsets.get(t)?.get(hits);
  if (had) return had;
  if (job?.t !== t || job.hits !== hits) job = { t, hits, g: offsetSteps(t, hits) };
  const r = sliceLeft() > 0 ? runSlice(job.g) : undefined;
  if (!r) {
    markSlicePending();
    return null;
  }
  job = null;
  vehicleWorkDone();
  return r.value;
}

const shiftedCache = new WeakMap<object, { key: string; out: unknown[] }>();

/** The hits with their points (and exits) moved by `o` (the same array when `o` is zero); kept per array and offset. */
export function shiftHits<H extends { local: Vec3 | null; exit?: Vec3 | null }>(hits: H[], o: Vec3): H[] {
  if (o[0] === 0 && o[1] === 0 && o[2] === 0) return hits;
  const key = o.join(',');
  const c = shiftedCache.get(hits);
  if (c && c.key === key) return c.out as H[];
  const move = (p: Vec3): Vec3 => [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
  const out = hits.map((h) => (h.local ? hitWith(h, { local: move(h.local), exit: h.exit ? move(h.exit) : h.exit } as Partial<H>) : h));
  shiftedCache.set(hits, { key, out });
  return out;
}

const restCache = new WeakMap<object, { at: ReadonlyMap<number, Vec3>; out: unknown[] }>();

/**
 * The hits with the points `at` gives for some of them (a turret's, turned back to rest), by hit id. Kept per array
 * and map: the frame asks each time, and a new array each time had the whole heat made again every frame, two seconds
 * of it on a tank of 394 hits.
 */
export function hitsAtRest<H extends { id: number; local: Vec3 | null }>(hits: H[], at: ReadonlyMap<number, Vec3>): H[] {
  if (!at.size) return hits;
  const c = restCache.get(hits);
  if (c && c.at === at) return c.out as H[];
  const out = hits.some((h) => at.has(h.id)) ? hits.map((h) => (at.has(h.id) ? hitWith(h, { local: at.get(h.id)! } as Partial<H>) : h)) : hits;
  restCache.set(hits, { at, out });
  return out;
}

/** How well a vehicle's hits lie on its figure once moved: the median distance to the surface (m) and the share within a few cells. */
export interface FitResidual {
  median: number;
  /** Share of the hits within three of the field's cells (a hundredth of the figure each) of the surface. */
  near: number;
  hits: number;
}

const residuals = new WeakMap<Template, WeakMap<object, Map<string, FitResidual>>>();

/** The fit's residual for a figure and a vehicle's hits moved by `o` (null with no hits). */
export function fitResidual(t: Template, hits: { local: Vec3 | null }[], o: Vec3): FitResidual | null {
  const pts = hits.map((h) => h.local).filter((p): p is Vec3 => p !== null);
  if (!pts.length) return null;
  let byHits = residuals.get(t);
  if (!byHits) residuals.set(t, (byHits = new WeakMap()));
  let byOffset = byHits.get(hits);
  if (!byOffset) byHits.set(hits, (byOffset = new Map()));
  const cached = byOffset.get(o.join(','));
  if (cached) return cached;
  let f = fields.get(t);
  if (!f) fields.set(t, (f = distanceField(t)));
  const ds = pts.map((p) => distanceAt(f!, p[0] + o[0], p[1] + o[1], p[2] + o[2])).sort((a, b) => a - b);
  const r: FitResidual = { median: ds[Math.floor(ds.length / 2)], near: ds.filter((d) => d <= 3 * f!.cell).length / ds.length, hits: ds.length };
  byOffset.set(o.join(','), r);
  return r;
}
