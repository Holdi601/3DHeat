/**
 * What a hero suffers or is protected by, from the table's own rows. `status` begins a state as the game itself
 * holds it, `status_end` ends it, `text` its word; `transform` / `transform_end` another form, `text` its name. Such a
 * table's effects' names are only read for what the states do not cover (a slow, a shield). Else `modifier` begins an effect on the row's hero,
 * `modifier_end` ends it, `text` its name. Only effects with a recorded end are signs, and only where the state is
 * the name's last word: a leap called `..._shield_jump` is no shield.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';
import { abilityColumnsHere } from './abilityColumns';
import type { Dataset } from '../state/types';
import { rowReader } from '../data/packed';

export type Status = 'stunned' | 'silenced' | 'rooted' | 'disarmed' | 'slowed' | 'shielded' | 'immune' | 'invisible' | 'muted' | 'hexed' | 'feared' | 'taunted' | 'asleep' | 'blind' | 'invulnerable' | 'unstoppable' | 'transformed';
/** The words of `status` rows. */
const WORDS: ReadonlySet<string> = new Set<Status>(['stunned', 'silenced', 'rooted', 'disarmed', 'slowed', 'shielded', 'immune', 'invisible', 'muted', 'hexed', 'feared', 'taunted', 'asleep', 'blind', 'invulnerable', 'unstoppable']);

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
  /** Which match it is of (`data/matchRows.ts`). */
  match: number;
}

const cache = new WeakMap<object, Map<number, Span[]>>();
const jobs = new WeakMap<object, SliceJob<Map<number, Span[]>>>();
const STEP_ROWS = 1 << 15;

/** Each person's states in the order they began, once worked out; null meanwhile. */
export function statusSpansSoon(d: Dataset): Map<number, Span[]> | null {
  return sliced(cache, jobs, rowsOf(d), () => statusSteps(d)) ?? null;
}

export function* statusSteps(d: Dataset): SliceJob<Map<number, Span[]>> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  yield* abilityColumnsHere(d);
  const out = new Map<number, Span[]>();
  cache.set(rowsOf(d), out);
  const col = (name: string) => d.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name);
  const event = col('event');
  const text = col('text');
  /** Event -> whether it begins (1) or ends (-1) one, and which of the table's three ways. */
  const ways = [['modifier', 'modifier_end'], ['status', 'status_end'], ['transform', 'transform_end']].map(([a, b]) => [event?.categories?.indexOf(a) ?? -1, event?.categories?.indexOf(b) ?? -1]);
  if (!event || !text?.categories || !ways.some(([a, b]) => a >= 0 && b >= 0) || !d.time) return out;
  cache.delete(rowsOf(d));
  const said = new Set<string>();
  const words = text.categories.map((c): Status | null => (WORDS.has(c.trim()) ? (c.trim() as Status) : null));
  const ev = rowReader(event);
  const tx = rowReader(text);
  if (ways[1][0] >= 0) for (let r = 0; r < d.count; r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    if (ev(r) === ways[1][0]) said.add(words[tx(r)] ?? '');
  }
  const states = [text.categories.map(statusOf).map((s) => (s && ways[1][0] >= 0 && s !== 'slowed' && s !== 'shielded' ? null : s && said.has(s) ? null : s)), words, text.categories.map((): Status => 'transformed')];
  const idx = yield* personRowsSteps(d);
  const matchAt = matchIdsOf(d).at;
  let walked = 0;
  for (let p = 0; idx && p + 1 < idx.start.length; p++) {
    const open = new Map<string, Span[]>();
    const spans: Span[] = [];
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = idx.rows[k];
      const way = ways.findIndex(([a, b]) => ev(row) === a || ev(row) === b);
      const status = way < 0 ? null : states[way][tx(row)];
      if (!status) continue;
      const match = matchAt(row);
      const key = `${match}|${way}|${tx(row)}`;
      if (ev(row) === ways[way][0]) open.set(key, [...(open.get(key) ?? []), { status, from: d.time[row], to: NaN, row, match }]);
      else {
        const s = open.get(key)?.shift();
        if (s) spans.push({ ...s, to: d.time[row] });
      }
    }
    if (spans.length) out.set(p, spans.sort((a, b) => a.from - b.from));
  }
  cache.set(rowsOf(d), out);
  return out;
}

/** A person's states at `t` in `match`, each once. */
export function statusAt(spans: readonly Span[] | undefined, t: number, match = ANY_MATCH): Status[] {
  const out: Status[] = [];
  for (const s of spans ?? []) {
    if (s.from > t) break;
    if (match !== ANY_MATCH && s.match !== match) continue;
    if (t < s.to && !out.includes(s.status)) out.push(s.status);
  }
  return out;
}
