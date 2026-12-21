/**
 * What the heat counts, in six choices: the row's `Event type` (data/canonical.ts)
 * put in the words of a player. Nothing of its own: a choice is the filter on that
 * column, so the Filter page, the chips and the six buttons always agree.
 */

import { CANON, EVENT_KINDS, type EventKind } from '../../data/canonical';
import type { SliceJob } from '../../data/slices';
import type { Dataset, FilterSpec } from '../../state/types';

export const COUNTED = ['all', 'went', 'fired', 'hit', 'out', 'made'] as const;
export type Counted = (typeof COUNTED)[number];

/** The events each one counts; where players were hit is the damage they took, or the hits where the source says no more. */
const EVENTS: Record<Exclude<Counted, 'all'>, readonly EventKind[][]> = {
  went: [['position']],
  fired: [['fire', 'launch']],
  hit: [['damage'], ['hit']],
  out: [['death', 'destroyed', 'crash']],
  made: [['kill']],
};

const eventColumn = (d: Pick<Dataset, 'attrs'>) => d.attrs.find((a) => a.name === CANON.event && a.kind === 'category');

/** Rows gone through between the pauses of `kindsSteps`. */
const ROWS = 1 << 18;

/** The kinds of events the rows hold, a stretch of them at a time: the added column's own list names every kind there could be. */
export function* kindsSteps(d: Dataset): SliceJob<ReadonlySet<EventKind>> {
  const seen = new Uint8Array(EVENT_KINDS.length);
  const col = eventColumn(d);
  if (col) {
    const { data } = col;
    const n = Math.min(d.count, data.length);
    for (let from = 0; from < n; from += ROWS) {
      const to = Math.min(n, from + ROWS);
      for (let r = from; r < to; r++) seen[data[r]] = 1;
      yield;
    }
  }
  return new Set(EVENT_KINDS.filter((_, i) => seen[i]));
}

/** The values of the column one choice allows; null where the data has none of them. */
export function valuesOf(c: Exclude<Counted, 'all'>, held: ReadonlySet<EventKind>): number[] | null {
  for (const list of EVENTS[c]) {
    const there = list.filter((k) => held.has(k));
    if (there.length) return there.map((k) => EVENT_KINDS.indexOf(k)).sort((a, b) => a - b);
  }
  return null;
}

/** The choices the data has something for; with one kind only there is nothing to choose. */
export function countedIn(held: ReadonlySet<EventKind>): Counted[] {
  const some = COUNTED.filter((c) => c !== 'all' && valuesOf(c, held)) as Exclude<Counted, 'all'>[];
  return some.length > 1 || (some.length === 1 && held.size > 1) ? ['all', ...some] : [];
}

/** The choices the filter in force stands for: `['all']` without one, null for a filter that is none of them. */
export function countedNow(filters: readonly FilterSpec[], held: ReadonlySet<EventKind>): Counted[] | null {
  const f = filters.find((x) => x.kind === 'categories' && x.column === CANON.event);
  if (!f || f.kind !== 'categories') return ['all'];
  const rest = new Set(f.allowed.filter((v) => held.has(EVENT_KINDS[v])));
  const out: Counted[] = [];
  for (const c of COUNTED) {
    const v = c === 'all' ? null : valuesOf(c, held);
    if (!v || !v.every((x) => rest.has(x))) continue;
    out.push(c);
    for (const x of v) rest.delete(x);
  }
  return out.length && !rest.size ? out : null;
}

/** The filters with the choice made: only this, the lit one again everything, `also` this one as well (or no more). */
export function count(filters: readonly FilterSpec[], held: ReadonlySet<EventKind>, c: Counted, also = false): FilterSpec[] {
  const rest = filters.filter((x) => !(x.kind === 'categories' && x.column === CANON.event));
  const now = countedNow(filters, held) ?? [];
  const lit = now.includes(c);
  let next: Counted[];
  if (c === 'all') next = [];
  else if (also) next = lit ? now.filter((x) => x !== c) : [...now.filter((x) => x !== 'all'), c];
  else next = lit && now.length === 1 ? [] : [c];
  const allowed = [...new Set(next.flatMap((x) => (x === 'all' ? [] : (valuesOf(x, held) ?? []))))].sort((a, b) => a - b);
  return allowed.length ? [...rest, { kind: 'categories', column: CANON.event, allowed }] : rest;
}
