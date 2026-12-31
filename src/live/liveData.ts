/**
 * Which datasets are a live view's (`live.ts`): each few hundred milliseconds a new one stands in for the last,
 * the same session with more rows. What reacts to "other data loaded" (a session asking the host's view again,
 * the level pick) takes such a swap for what it is, more of the same data.
 */

import { shareTurn } from '../session/shareTurn';
import { noteOrigin } from '../state/dataOrigin';
import { sameData } from '../state/lineage';
import type { Dataset } from '../state/types';

const live = new WeakSet<Dataset>();

/** `sid`: the live match it is of; `fromHost`: the session's host's. Kept with it, also once nobody watches it any more. */
export function markLiveData(d: Dataset, sid = '', fromHost = false): void {
  live.add(d);
  noteOrigin(d, { kind: 'live', sid, fromHost, turn: shareTurn() });
}

/** A live view's dataset. */
export function isLiveData(d: Dataset | null | undefined): boolean {
  return !!d && live.has(d);
}

/** `next` is the live view's newer dataset of the data `prev` showed. */
export function liveSwap(prev: Dataset | null, next: Dataset | null): boolean {
  return !!prev && !!next && live.has(next) && live.has(prev) && sameData(prev, next);
}
