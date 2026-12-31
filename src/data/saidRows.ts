/**
 * Rows that say nothing of who they are of: a recording's event rows (someone is hit, gives up, is arrested) often
 * name the person and leave the figure, the item and the weapon's state empty. Taken as they are, a person had no
 * figure for the moment such a row was the latest and was drawn as a box. An empty name means "nothing said": what the
 * person's last row with a name says goes on.
 */

import { rowsOf } from '../state/lineage';
import type { AttributeColumn, Dataset } from '../state/types';
import { sliced, type SliceJob } from './slices';
import { cell } from './packed';
import { whoseRows } from './matchRows';

const STEP = 1 << 16;
const NONE = 0xffffffff;

/**
 * Per row, the row to read a unit's name, item and state from: itself where any of `names` is filled, else the last
 * row of the same person before it that is, else the first after it; itself where the person never has a name. Null
 * where every row has one. Rows in time order, as the loaders leave them.
 */
export function* saidRowsSteps(d: Pick<Dataset, 'count' | 'personId' | 'personLabels'> & Partial<Dataset>, names: readonly AttributeColumn[]): SliceJob<Uint32Array | null> {
  const empty = names.map((a) => (a.categories ?? []).map((c) => !String(c ?? '').trim()));
  if (!d.personId || !names.length || !empty.every((e) => e.some(Boolean))) return null;
  const silent = (r: number) => names.every((a, i) => empty[i][cell(a, r)] !== false);
  // Of the same match: a player of several loaded together has another vehicle in the next one.
  const whose = whoseRows(d);
  const last = new Uint32Array(whose.count).fill(NONE);
  const out = new Uint32Array(d.count);
  let any = false;
  for (let r = 0; r < d.count; r++) {
    if (r % STEP === STEP - 1) yield;
    const p = whose.at(r);
    if (!silent(r)) last[p] = r;
    else if (last[p] !== NONE) any = true;
    out[r] = last[p] === NONE ? r : last[p];
  }
  yield;
  // Before a person's first name: that name.
  last.fill(NONE);
  for (let r = d.count - 1; r >= 0; r--) {
    if (r % STEP === 0) yield;
    const p = whose.at(r);
    if (!silent(r)) last[p] = r;
    else if (out[r] === r && last[p] !== NONE) {
      out[r] = last[p];
      any = true;
    }
  }
  return any ? out : null;
}

const cache = new WeakMap<Dataset, Uint32Array | null>();
const jobs = new WeakMap<Dataset, SliceJob<Uint32Array | null>>();

/** `saidRowsSteps` for the frame: undefined while it is worked out a slice a frame. */
export function saidRowsSoon(d: Dataset, names: readonly AttributeColumn[]): Uint32Array | null | undefined {
  return sliced(cache, jobs, rowsOf(d), () => saidRowsSteps(d, names));
}
