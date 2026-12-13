/**
 * Which datasets are a live view's (`live.ts`): each few hundred milliseconds a new one stands in for the last,
 * the same session with more rows. What reacts to "other data loaded" (a session asking the host's view again,
 * the level pick) takes such a swap for what it is, more of the same data.
 */

import { sameData } from '../state/lineage';
import type { Dataset } from '../state/types';

const live = new WeakSet<Dataset>();

export function markLiveData(d: Dataset): void {
  live.add(d);
}

/** A live view's dataset. */
export function isLiveData(d: Dataset | null | undefined): boolean {
  return !!d && live.has(d);
}

/** `next` is the live view's newer dataset of the data `prev` showed. */
export function liveSwap(prev: Dataset | null, next: Dataset | null): boolean {
  return !!prev && !!next && live.has(next) && live.has(prev) && sameData(prev, next);
}
