/**
 * What a hero suffers or is protected by, from the table's own rows: `modifier` begins an effect on the row's hero,
 * `modifier_end` ends it, `text` its name. Only effects with a recorded end are signs, and only where the state is
 * the name's last word: a leap called `..._shield_jump` is no shield.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { rowReader } from '../data/packed';

export type Status = 'stunned' | 'silenced' | 'rooted' | 'disarmed' | 'slowed' | 'shielded' | 'immune' | 'invisible';

const LAST: readonly [RegExp, Status][] = [
  [/_(stun|stunned|bash|bashed)$/, 'stunned'],
  [/_silenced?$/, 'silenced'],
  [/_(root|rooted)$/, 'rooted'],
  [/_(disarm|disarmed)$/, 'disarmed'],
  [/_(slow|slowed)$/, 'slowed'],
  [/_(shield|barrier)$/, 'shielded'],
  [/_(immune|immunity)$/, 'immune'],
  [/_(invis|invisible|invisibility)$/, 'invisible'],
];

/** The state an effect's name says; null: none we have a sign for. */
export function statusOf(effect: string): Status | null {
  const e = effect.trim().toLowerCase();
  return LAST.find(([re]) => re.test(e))?.[1] ?? null;
}

export interface Span {
  status: Status;
  from: number;
  to: number;
  row: number;
}

const cache = new WeakMap<object, Map<number, Span[]>>();
const jobs = new WeakMap<object, SliceJob<Map<number, Span[]>>>();
const STEP_ROWS = 1 << 15;

/** Each person's states in the order they began, once worked out; null meanwhile. */
export function statusSpansSoon(d: Dataset): Map<number, Span[]> | null {
  return sliced(cache, jobs, rowsOf(d), () => statusSteps(d)) ?? null;
}

export function* statusSteps(d: Dataset): Generator<void, Map<number, Span[]>, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const out = new Map<number, Span[]>();
  cache.set(rowsOf(d), out);
  const col = (name: string) => d.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name);
  const event = col('event');
  const text = col('text');
  const on = event?.categories?.indexOf('modifier') ?? -1;
  const off = event?.categories?.indexOf('modifier_end') ?? -1;
  if (!event || !text?.categories || on < 0 || off < 0 || !d.time) return out;
  const states = text.categories.map(statusOf);
  cache.delete(rowsOf(d));
  const idx = yield* personRowsSteps(d);
  const ev = rowReader(event);
  const tx = rowReader(text);
  let walked = 0;
  for (let p = 0; idx && p + 1 < idx.start.length; p++) {
    const open = new Map<number, Span[]>();
    const spans: Span[] = [];
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = idx.rows[k];
      const status = states[tx(row)];
      if (!status) continue;
      if (ev(row) === on) open.set(tx(row), [...(open.get(tx(row)) ?? []), { status, from: d.time[row], to: NaN, row }]);
      else if (ev(row) === off) {
        const s = open.get(tx(row))?.shift();
        if (s) spans.push({ ...s, to: d.time[row] });
      }
    }
    if (spans.length) out.set(p, spans.sort((a, b) => a.from - b.from));
  }
  cache.set(rowsOf(d), out);
  return out;
}

/** A person's states at `t`, each once. */
export function statusAt(spans: readonly Span[] | undefined, t: number): Status[] {
  const out: Status[] = [];
  for (const s of spans ?? []) {
    if (s.from > t) break;
    if (t < s.to && !out.includes(s.status)) out.push(s.status);
  }
  return out;
}
