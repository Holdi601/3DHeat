/**
 * The columns abilities are read from. A load leaves the seldom filled ones in the files (`data/columnStore.ts`): where
 * a cast was aimed, at whom, which way the hero looked. Read without them, no wall, no cone and no thrown circle of a
 * match was ever drawn, so each reader waits for them first.
 */

import { ABILITY_COLUMNS } from '../data/abilityColumns';
import { columnsPending } from '../data/columnWant';
import { sliceBudget, WAIT, type SliceJob } from '../data/slices';
import type { Dataset } from '../state/types';

export { ABILITY_COLUMNS };

let atOnce = 0;

/** Runs a reader to its end now, with the columns that are here: it must not wait for a frame that comes after it. */
export function readNow<T>(g: SliceJob<T>): T {
  atOnce++;
  try {
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
    }
  } finally {
    atOnce--;
  }
}

/** Whether a table has abilities at all: only then are the columns fetched. */
const uses = (d: Dataset) => !!d.attrs.find((a) => a.name.trim().toLowerCase() === 'event')?.categories?.some((c) => /^(ability(_\w+)?|gadget\w*|cast_\w+|status|modifier)$/i.test(c.trim()));

/** Waits until they are here. */
export function* abilityColumnsHere(d: Dataset): SliceJob<void> {
  if (!atOnce && sliceBudget.ms !== Infinity && uses(d)) while (columnsPending(ABILITY_COLUMNS)) yield WAIT;
}
