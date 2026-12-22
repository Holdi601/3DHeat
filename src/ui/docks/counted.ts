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

/**
 * The kinds of events the rows hold, each with its value in the column: the added column lists only the kinds that
 * occur, in the taxonomy's order (data/canonical.ts), so a kind's value is its place in that list, not in `EVENT_KINDS`.
 */
export type Held = ReadonlyMap<EventKind, number>;

/** Worked out once per dataset: `useSoon` asks again on every draw, and a job that pauses would never be done. */
const heldOf = new WeakMap<Dataset, Held>();

/** The kinds of events the rows hold, a stretch of them at a time. */
export function* kindsSteps(d: Dataset): SliceJob<Held> {
  const known = heldOf.get(d);
  if (known) return known;
  const out = new Map<EventKind, number>();
  const col = eventColumn(d);
  if (col) {
    const labels = col.categories ?? [];
    const seen = new Uint8Array(labels.length);
    const { data } = col;
    const n = Math.min(d.count, data.length);
    for (let from = 0; from < n; from += ROWS) {
      const to = Math.min(n, from + ROWS);
      for (let r = from; r < to; r++) if (data[r] < labels.length) seen[data[r]] = 1;
      yield;
    }
    for (let v = 0; v < labels.length; v++) if (seen[v] && (EVENT_KINDS as readonly string[]).includes(labels[v])) out.set(labels[v] as EventKind, v);
  }
  heldOf.set(d, out);
  return out;
}

/** The values in the column of what one choice counts; null where the data has none of them. */
export function valuesOf(c: Exclude<Counted, 'all'>, held: Held): number[] | null {
  for (const list of EVENTS[c]) {
    const there = list.filter((k) => held.has(k));
    if (there.length) return there.map((k) => held.get(k)!).sort((a, b) => a - b);
  }
  return null;
}

/** The choices the data has something for; with one kind only there is nothing to choose. */
export function countedIn(held: Held): Counted[] {
  const some = COUNTED.filter((c) => c !== 'all' && valuesOf(c, held)) as Exclude<Counted, 'all'>[];
  return some.length > 1 || (some.length === 1 && held.size > 1) ? ['all', ...some] : [];
}

/** The choices the filter in force stands for: `['all']` without one, null for a filter that is none of them. */
export function countedNow(filters: readonly FilterSpec[], held: Held): Counted[] | null {
  const f = filters.find((x) => x.kind === 'categories' && x.column === CANON.event);
  if (!f || f.kind !== 'categories') return ['all'];
  const codes = new Set(held.values());
  const rest = new Set(f.allowed.filter((v) => codes.has(v)));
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
export function count(filters: readonly FilterSpec[], held: Held, c: Counted, also = false): FilterSpec[] {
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
