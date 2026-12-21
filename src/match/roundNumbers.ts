/**
 * "Round" as a column of its own where the table has none: data whose sessions
 * are its rounds (CS2's `roundId` "<match> #NN") says a row's round only in its
 * session's name, and the Filters panel lists columns. In the page and not in
 * the load, so a load through the native core gets it too.
 */

import { roundNumberColumn } from '../data/outcome';
import { inFrames, slicing, type SliceJob } from '../data/slices';
import type { Dataset } from '../state/types';
import { roundsOf } from './rounds';

/** Rows a step goes over before it may pause. */
const ROWS_A_STEP = 1 << 18;

export function* roundNumbersSteps(ds: Dataset): SliceJob<boolean> {
  const rounds = ds.sessionId && !roundNumberColumn(ds) && !ds.attrs.some((a) => a.name === 'round') ? roundsOf(ds) : null;
  if (!rounds || !ds.sessionId) return false;
  const data = new Float32Array(ds.count);
  let min = Infinity;
  let max = -Infinity;
  for (const r of rounds) {
    min = Math.min(min, r.number);
    max = Math.max(max, r.number);
  }
  for (let i = 0; i < ds.count; i++) {
    data[i] = rounds[ds.sessionId[i]]?.number ?? NaN;
    if ((i & (ROWS_A_STEP - 1)) === ROWS_A_STEP - 1) yield;
  }
  // Another run may have been first (between frames here, at once in the store).
  if (ds.attrs.some((a) => a.name === 'round')) return false;
  ds.attrs.push({ name: 'round', kind: 'number', data, min, max });
  return true;
}

/** Adds the column to the dataset, once; whether it did. */
export function addRoundNumbers(ds: Dataset): boolean {
  const g = roundNumbersSteps(ds);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `addRoundNumbers` between frames, ahead of the store taking a load. */
export async function addRoundNumbersSliced(ds: Dataset): Promise<void> {
  if (slicing()) await inFrames(roundNumbersSteps(ds));
  else addRoundNumbers(ds);
}
