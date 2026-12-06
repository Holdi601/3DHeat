/**
 * Which datasets are made from which.
 *
 * The store's dataset is swapped for reasons other than a load: the figure
 * overlay stands in for the loaded data while its mode is on (match/overlay.ts),
 * the teams are lined up by side (data/teamSides.ts). The view treats a load
 * and such a swap differently - a load frames the new data, a swap keeps the
 * camera where the viewer put it - so a derived dataset says what it was made
 * from here.
 */

import type { Dataset } from './types';

const parents = new WeakMap<Dataset, Dataset>();

/** Records that `derived` was made from `from`. */
export function deriveFrom(derived: Dataset, from: Dataset): void {
  if (derived !== from) parents.set(derived, from);
}

/** The loaded dataset a derived one comes from (itself when it was loaded). */
export function rootOf(d: Dataset): Dataset {
  let at = d;
  for (let i = 0; i < 32; i++) {
    const up = parents.get(at);
    if (!up) break;
    at = up;
  }
  return at;
}

/**
 * Whether two datasets show the same loaded data: one made from the other, or
 * both from one, or a copy sharing its position columns.
 */
export function sameData(a: Dataset | null, b: Dataset | null): boolean {
  if (!a || !b) return false;
  if (a === b || rootOf(a) === rootOf(b)) return true;
  return a.count > 0 && a.px === b.px && a.pz === b.pz;
}

const sameRows = new WeakMap<Dataset, Dataset>();

/**
 * Records that `derived` is `from` with other heights alone (`py`, `pyTrue`, the bounds' heights): the ground fit's
 * dataset (`data/groundFitRun.ts`). Everything else - rows, units, times, events - is the same, so work that reads no
 * heights is kept for both (`rowsOf`).
 */
export function deriveHeights(derived: Dataset, from: Dataset): void {
  if (derived === from) return;
  parents.set(derived, from);
  sameRows.set(derived, rowsOf(from));
}

/**
 * The dataset whose rows `d` has, heights aside (itself unless the ground fit made it): the key for anything worked
 * out from a dataset that never reads a height, so the ground fit moving units onto the level does not make it again.
 */
export function rowsOf(d: Dataset): Dataset {
  return sameRows.get(d) ?? d;
}

/** Whether `next` differs from `prev` in its heights alone (`deriveHeights`). */
export function heightsOnly(prev: Dataset | null, next: Dataset | null): boolean {
  return !!prev && !!next && prev !== next && rowsOf(prev) === rowsOf(next);
}

/** Datasets whose heights the ground fit may still change, and since when (ms). */
const settling = new WeakMap<Dataset, number>();
/** Longest a dataset counts as settling: work waiting on it goes ahead after this whatever the fit does. */
const SETTLE_MAX_MS = 15_000;

/**
 * Says that the ground fit is checking `d` (`on`), or done with it: while it checks, the heights may still be
 * handed over as a new dataset (`deriveHeights`), and work that reads heights and is costly to make (the motion
 * model) waits rather than being made twice.
 */
export function settleHeights(d: Dataset, on: boolean): void {
  if (on) settling.set(d, performance.now());
  else settling.delete(d);
}

/** Whether `d`'s heights may still change (`settleHeights`), for at most `SETTLE_MAX_MS`. */
export function heightsSettling(d: Dataset): boolean {
  const since = settling.get(d);
  return since !== undefined && performance.now() - since < SETTLE_MAX_MS;
}
