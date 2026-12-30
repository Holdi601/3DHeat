/**
 * Where the action is: the box a first look and "Frame" (F) put in view.
 *
 * The whole extent of a recording is the wrong thing to frame. A War Thunder
 * ground battle reaches out to airfields fifteen and twenty kilometres from the
 * fight, an aircraft's climb and the odd stray row stretch it further, and
 * framed whole the battle itself is a dot in the middle of the screen. So the
 * box is the densest part of the data instead: the ground is cut into a grid,
 * the busiest cells are taken until they hold nine tenths of the rows, and the
 * box is drawn round the rows in them, its height the 2nd to 98th percentile of
 * theirs. Dense cells far from the main cluster and small beside it - the
 * airfields, where aircraft stand - are left out (`mainClusters`). Where the data says what its rows are (the canonical "Event type"
 * column, data/canonical.ts), the fights alone decide (hits, damage, kills,
 * deaths), as they are what a first look is for.
 *
 * "Frame everything" (Shift+F) still frames the full extent.
 *
 * At most `SAMPLE` rows are read, strided (and `FIGHT_SAMPLE` looked at for
 * fights), so it costs a few milliseconds on any dataset; the answer is kept
 * per dataset. It runs on the frame that frames a load: 250,000 rows read three
 * times over, strided, were 30-50 ms of that frame on ten million rows.
 */

import type { Bounds, Dataset } from '../state/types';

/** The share of the rows (or fights) the box holds. */
export const ACTION_SHARE = 0.9;
/** Cells along each side of the ground grid. */
const GRID = 64;
/** Rows read at most, for the box round all rows. */
const SAMPLE = 65_536;
/** Rows looked at at most for the fights: they are fewer, and their box decides where there are enough of them. */
const FIGHT_SAMPLE = 250_000;
/** The canonical event column's name (`CANON.event`, data/canonical.ts). */
export const EVENT_COLUMN = 'Event type';
/** The event kinds that are fighting. */
const FIGHT = new Set(['hit', 'damage', 'kill', 'death', 'destroyed', 'explosion']);
/** Fewer fights than this sampled and the positions decide instead. */
const MIN_FIGHTS = 40;
/** A cluster of dense cells this small beside the biggest is left out (`mainClusters`). */
const CLUSTER_SHARE = 0.25;
/** A box this close to the full extent is the full extent. */
const NO_GAIN = 0.8;

const cache = new WeakMap<Dataset, Bounds>();
/**
 * The boxes by position column: a dataset made anew over the same rows (its teams lined up anew, a team map switched,
 * the figure overlay's copy sharing them) has the box of the one before, without a read of its own on its first frame.
 */
const byColumns = new WeakMap<object, { py: unknown; pz: unknown; count: number; codes: unknown; box: Bounds }>();

/** The event codes the box went by (null: all rows), the identity a box by columns is checked against. */
function eventCodes(d: Dataset): { codes: ArrayLike<number>; fights: Set<number> } | null {
  const col = d.attrs.find((a) => a.name === EVENT_COLUMN && a.kind === 'category');
  const fights = col?.categories && col.data.length >= d.count ? fightCodes(col.categories) : null;
  return fights ? { codes: col!.data, fights } : null;
}

function known(d: Dataset): Bounds | null {
  const hit = cache.get(d);
  if (hit) return hit;
  const k = byColumns.get(d.px);
  if (!k || k.py !== d.py || k.pz !== d.pz || k.count !== d.count || k.codes !== (eventCodes(d)?.codes ?? null)) return null;
  cache.set(d, k.box);
  return k.box;
}

/**
 * Of the dense cells, the clusters that matter: cells two apart or closer
 * join, and a cluster is kept when it holds at least `CLUSTER_SHARE` of the
 * biggest one's rows. An airfield is dense - aircraft stand and taxi there -
 * but small beside the battle, and kilometres from it; two equal fights in
 * two places are both kept.
 */
function mainClusters(dense: Uint8Array, counts: Uint32Array): Uint8Array {
  const label = new Int32Array(GRID * GRID).fill(-1);
  const mass: number[] = [];
  const stack: number[] = [];
  for (let c = 0; c < dense.length; c++) {
    if (!dense[c] || label[c] >= 0) continue;
    const id = mass.length;
    let sum = 0;
    label[c] = id;
    stack.push(c);
    while (stack.length) {
      const k = stack.pop()!;
      sum += counts[k];
      const kx = k % GRID;
      const kz = (k - kx) / GRID;
      for (let dz = -2; dz <= 2; dz++) {
        const z = kz + dz;
        if (z < 0 || z >= GRID) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const x = kx + dx;
          if (x < 0 || x >= GRID) continue;
          const j = z * GRID + x;
          if (dense[j] && label[j] < 0) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    mass.push(sum);
  }
  const top = Math.max(0, ...mass);
  const keep = new Uint8Array(GRID * GRID);
  for (let c = 0; c < keep.length; c++) if (label[c] >= 0 && mass[label[c]] >= top * CLUSTER_SHARE) keep[c] = 1;
  return keep;
}

/** The action box of a dataset (see the module comment); its full bounds where it cannot say. */
export function actionBounds(d: Dataset): Bounds {
  const hit = cache.get(d);
  if (hit) return hit;
  const job = actionBoundsJob(d);
  let r = job.next();
  while (!r.done) r = job.next();
  return r.value;
}

/** The action box worked out already, or null. */
export function cachedActionBounds(d: Dataset): Bounds | null {
  return known(d);
}

/**
 * The action box a few milliseconds at a time (a pause between the parts, `actionBoundsSteps`), kept for the dataset
 * when done: the frames after a load share it, rather than the first of them holding it all (`engine.ts`).
 */
export function* actionBoundsJob(d: Dataset): Generator<void, Bounds, void> {
  const hit = known(d);
  if (hit) return hit;
  const events = eventCodes(d);
  const box = yield* actionBoundsSteps(d.px, d.py, d.pz, d.count, d.bounds, events);
  cache.set(d, box);
  if (d.px && typeof d.px === 'object') byColumns.set(d.px, { py: d.py, pz: d.pz, count: d.count, codes: events?.codes ?? null, box });
  return box;
}

function fightCodes(categories: string[]): Set<number> | null {
  const out = new Set<number>();
  categories.forEach((c, i) => {
    if (FIGHT.has(c.toLowerCase())) out.add(i);
  });
  return out.size ? out : null;
}

/**
 * The action box of positions `px/py/pz` (`count` rows, `bounds` their extent).
 * `events`, when given, marks the fighting rows: their category codes and the
 * codes that are fights.
 */
export function computeActionBounds(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  pz: ArrayLike<number>,
  count: number,
  bounds: Bounds,
  events: { codes: ArrayLike<number>; fights: Set<number> } | null = null,
): Bounds {
  const steps = actionBoundsSteps(px, py, pz, count, bounds, events);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** Rows read between two pauses of `actionBoundsSteps`. */
const STEP_ROWS = 8192;

/** `computeActionBounds` with a pause every `STEP_ROWS` rows read and between its passes. */
export function* actionBoundsSteps(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  pz: ArrayLike<number>,
  count: number,
  bounds: Bounds,
  events: { codes: ArrayLike<number>; fights: Set<number> } | null = null,
): Generator<void, Bounds, void> {
  const n = Math.min(count, px.length, py.length, pz.length);
  const spanX = bounds.maxX - bounds.minX;
  const spanZ = bounds.maxZ - bounds.minZ;
  if (n < 2 || !(spanX > 0 || spanZ > 0) || !Number.isFinite(spanX + spanZ)) return bounds;
  const stride = Math.max(1, Math.ceil(n / SAMPLE));

  // The rows that decide: the fights where there are enough of them, else all. Read once, strided, into compact arrays
  // that the passes below go through: each pass reading the ten-million-row columns again at the stride missed the
  // cache on every row, 20-30 ms of the frame that frames a load.
  const fightStride = Math.max(1, Math.ceil(n / FIGHT_SAMPLE));
  const cap = Math.max(Math.ceil(n / stride), events ? Math.ceil(n / fightStride) : 0);
  const sx = new Float32Array(cap);
  const sy = new Float32Array(cap);
  const sz = new Float32Array(cap);
  let rowCount = 0;
  if (events) {
    for (let i = 0, k = 0; i < n; i += fightStride) {
      if (++k % STEP_ROWS === 0) yield;
      if (!events.fights.has(events.codes[i])) continue;
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y)) continue;
      sx[rowCount] = x;
      sy[rowCount] = y;
      sz[rowCount] = z;
      rowCount++;
    }
    if (rowCount < MIN_FIGHTS) rowCount = 0;
  }
  if (!rowCount) {
    for (let i = 0, k = 0; i < n; i += stride) {
      if (++k % STEP_ROWS === 0) yield;
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y)) continue;
      sx[rowCount] = x;
      sy[rowCount] = y;
      sz[rowCount] = z;
      rowCount++;
    }
  }
  if (rowCount < 2) return bounds;
  yield;

  // The ground grid: rows per cell.
  const cw = Math.max(spanX, 1e-9) / GRID;
  const ch = Math.max(spanZ, 1e-9) / GRID;
  const cellOf = (x: number, z: number) => {
    const cx = Math.min(GRID - 1, Math.max(0, Math.floor((x - bounds.minX) / cw)));
    const cz = Math.min(GRID - 1, Math.max(0, Math.floor((z - bounds.minZ) / ch)));
    return cz * GRID + cx;
  };
  const cells = new Uint16Array(rowCount);
  const counts = new Uint32Array(GRID * GRID);
  for (let r = 0; r < rowCount; r++) counts[(cells[r] = cellOf(sx[r], sz[r]))]++;

  // The busiest cells, until they hold the share.
  const order = Array.from(counts.keys()).filter((c) => counts[c] > 0);
  order.sort((a, b) => counts[b] - counts[a]);
  const dense = new Uint8Array(GRID * GRID);
  const want = rowCount * ACTION_SHARE;
  let held = 0;
  for (const c of order) {
    dense[c] = 1;
    held += counts[c];
    if (held >= want) break;
  }
  const keep = mainClusters(dense, counts);
  yield;

  // The box round the rows in them; its height their 2nd to 98th percentile.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  // The heights, of which two order statistics are wanted: picked, not sorted (`kthSmallest`), into the sample's own
  // array (it is not read again).
  const all = sy;
  let m = 0;
  for (let r = 0; r < rowCount; r++) {
    if (!keep[cells[r]]) continue;
    const x = sx[r];
    const z = sz[r];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    all[m++] = sy[r];
  }
  if (!m) return bounds;
  yield;
  const ys = all.subarray(0, m);
  const at = (p: number) => Math.min(m - 1, Math.max(0, Math.floor(p * (m - 1))));
  const lo = at(0.02);
  let minY = kthSmallest(ys, lo, 0);
  // Everything from `lo` on is at least the low one: the high one is among them.
  let maxY = kthSmallest(ys, at(0.98), lo);

  // A margin, and never thinner than a cell.
  const padX = Math.max((maxX - minX) * 0.05, cw * 0.5);
  const padZ = Math.max((maxZ - minZ) * 0.05, ch * 0.5);
  minX = Math.max(bounds.minX, minX - padX);
  maxX = Math.min(bounds.maxX, maxX + padX);
  minZ = Math.max(bounds.minZ, minZ - padZ);
  maxZ = Math.min(bounds.maxZ, maxZ + padZ);
  if (!(maxY > minY)) {
    const pad = Math.max(1e-3, Math.min(maxX - minX, maxZ - minZ) * 0.01);
    minY -= pad;
    maxY += pad;
  }

  // The ground not worth narrowing when the box is most of it anyway; the
  // height still drops the stray rows far above and below.
  const area = (maxX - minX) * (maxZ - minZ);
  const full = Math.max(spanX, 1e-9) * Math.max(spanZ, 1e-9);
  if (area >= full * NO_GAIN) return { ...bounds, minY: Math.max(bounds.minY, minY), maxY: Math.min(bounds.maxY, maxY) };
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/**
 * The `k`-th smallest of `a` (0-based), as `a` sorted would have it at `k`, looking only at `a[from..]` (which must hold
 * it). Reorders `a` in place: after it, nothing before `k` is larger and nothing after it smaller. Linear on average
 * (Hoare's selection with a median-of-three pivot), where a sort is n log n.
 */
export function kthSmallest(a: Float32Array, k: number, from = 0): number {
  let lo = from;
  let hi = a.length - 1;
  while (hi > lo) {
    const mid = (lo + hi) >> 1;
    // The median of three to the middle: sorted or reversed runs stay linear.
    if (a[mid] < a[lo]) swap(a, mid, lo);
    if (a[hi] < a[lo]) swap(a, hi, lo);
    if (a[hi] < a[mid]) swap(a, hi, mid);
    const pivot = a[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        swap(a, i, j);
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k];
  }
  return a[k];
}

function swap(a: Float32Array, i: number, j: number): void {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}
