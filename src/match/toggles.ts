/**
 * Toggles and lasting states a hero turns on and off (a pack's `iconKinds` says which ids are toggles): they have no
 * cast to show, their on and off are the recording's `modifier` and `modifier_end` rows, `text` the modifier's name -
 * `modifier_<id>` or `modifier_<id>_<more>` (a toggle with two sides: `modifier_kez_switch_weapons_sai`).
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';
import { abilityColumnsHere } from './abilityColumns';
import type { Dataset } from '../state/types';
import { rowReader } from '../data/packed';

/** One modifier on a person: its name (an index of the `text` column's names), when it began and ended (Infinity: never). */
export interface ModSpan {
  text: number;
  from: number;
  to: number;
  /** Which match it is of (`data/matchRows.ts`). */
  match: number;
}

/** How long a toggle turned off is still shown, greyed, seconds. */
export const OFF_SHOWN_S = 1.5;

const cache = new WeakMap<object, Map<number, ModSpan[]>>();
const jobs = new WeakMap<object, SliceJob<Map<number, ModSpan[]>>>();
const STEP_ROWS = 1 << 15;

/** Each person's modifiers in the order they began, once worked out; null meanwhile. */
export function modifierSpansSoon(d: Dataset): Map<number, ModSpan[]> | null {
  return sliced(cache, jobs, rowsOf(d), () => modifierSteps(d)) ?? null;
}

const column = (d: Dataset, name: string) => d.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name);

/** The `text` column's names, for `ModSpan.text`. */
export function modifierNames(d: Dataset): readonly string[] {
  return column(d, 'text')?.categories ?? [];
}

export function* modifierSteps(d: Dataset): SliceJob<Map<number, ModSpan[]>> {
  yield* abilityColumnsHere(d);
  const out = new Map<number, ModSpan[]>();
  const event = column(d, 'event');
  const text = column(d, 'text');
  const on = event?.categories?.indexOf('modifier') ?? -1;
  const off = event?.categories?.indexOf('modifier_end') ?? -1;
  if (!event || !text?.categories || on < 0 || !d.time) return out;
  const idx = yield* personRowsSteps(d);
  const ev = rowReader(event);
  const tx = rowReader(text);
  const matchAt = matchIdsOf(d).at;
  let walked = 0;
  for (let p = 0; idx && p + 1 < idx.start.length; p++) {
    const open = new Map<string, ModSpan[]>();
    const spans: ModSpan[] = [];
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = idx.rows[k];
      const match = matchAt(row);
      const key = `${match}|${tx(row)}`;
      if (ev(row) === on) {
        const s = { text: tx(row), from: d.time[row], to: Infinity, match };
        spans.push(s);
        const list = open.get(key);
        if (list) list.push(s);
        else open.set(key, [s]);
      } else if (ev(row) === off) {
        const s = open.get(key)?.shift();
        if (s) s.to = d.time[row];
      }
    }
    if (spans.length) out.set(p, spans);
  }
  return out;
}

/** For each modifier name, the toggle it belongs to ('' none): `modifier_<id>` or `modifier_<id>_...`, the longest id. */
export function togglesOfNames(names: readonly string[], toggles: readonly string[]): string[] {
  const ids = [...toggles].sort((a, b) => b.length - a.length);
  return names.map((n) => {
    const m = n.trim().toLowerCase();
    if (!m.startsWith('modifier_')) return '';
    const rest = m.slice(9);
    return ids.find((id) => rest === id.toLowerCase() || rest.startsWith(`${id.toLowerCase()}_`)) ?? '';
  });
}

/** A person's toggles at `t` in `match`: those on, and those turned off at most `OFF_SHOWN_S` before (`on` false), each once. */
export function togglesAt(spans: readonly ModSpan[] | undefined, toggleOf: readonly string[], t: number, match = ANY_MATCH): { ability: string; on: boolean }[] {
  const out = new Map<string, boolean>();
  for (const s of spans ?? []) {
    if (s.from > t) break;
    if (match !== ANY_MATCH && s.match !== match) continue;
    const id = toggleOf[s.text];
    if (!id) continue;
    if (t < s.to) out.set(id, true);
    else if (t < s.to + OFF_SHOWN_S && !out.get(id)) out.set(id, false);
  }
  return [...out].map(([ability, on]) => ({ ability, on }));
}
