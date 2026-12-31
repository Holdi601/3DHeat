/**
 * A group's filter as a list of plain conditions - this column is one of these
 * values, or lies between two numbers - and back to the text the Compare
 * window keeps. The list is what a person edits; the text is for experts, and
 * the only form there is where it says more than such a list can.
 */

import { CANON, type EventKind } from '../data/canonical';
import { bindPredicate, simpleForm, type Column, type Schema } from './expr';

/** This column is one of these values, lies between two numbers, or is one of these numbers (single rounds: `round in [3, 7]`). */
export type Cond = { column: string; values: string[] } | { column: string; min: number; max: number } | { column: string; nums: number[] };

/** The conditions a filter text is, or null when it is more than that (or has a mistake). */
export function condsOf(filter: string, schema: Schema): Cond[] | null {
  let simple;
  try {
    simple = simpleForm(bindPredicate(filter, schema));
  } catch {
    return null;
  }
  if (!simple) return null;
  const out: Cond[] = [];
  for (const s of simple) {
    const col = schema.cols.find((c) => c.key === s.key);
    if (!col) return null;
    if (s.values) {
      if (!col.labels) return null;
      out.push({ column: col.name, values: s.values.map((i) => col.labels![i]) });
      continue;
    }
    if (s.nums) {
      out.push({ column: col.name, nums: s.nums });
      continue;
    }
    const [min, max] = s.range!;
    // "from" and "up to" of one column are one condition.
    const had = out.find((c): c is Extract<Cond, { min: number }> => 'min' in c && c.column === col.name);
    if (had) {
      had.min = Math.max(had.min, min);
      had.max = Math.min(had.max, max);
    } else out.push({ column: col.name, min, max });
  }
  return out;
}

const quoted = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const WORD = /^[A-Za-z_][\w.]*$/;
const RESERVED = new Set(['and', 'or', 'not', 'in', 'where', 'true', 'false']);
const named = (c: string) => (WORD.test(c) && !RESERVED.has(c.toLowerCase()) ? c : `\`${c}\``);

/** The text of a list of conditions; one that lets everything through says nothing. */
export function condsText(conds: readonly Cond[]): string {
  const out: string[] = [];
  for (const c of conds) {
    const col = named(c.column);
    if ('values' in c) {
      if (c.values.length) out.push(c.values.length === 1 ? `${col} == ${quoted(c.values[0])}` : `${col} in [${c.values.map(quoted).join(', ')}]`);
    } else if ('nums' in c) {
      if (c.nums.length) out.push(c.nums.length === 1 ? `${col} == ${c.nums[0]}` : `${col} in [${c.nums.join(', ')}]`);
    } else if (c.min === c.max) out.push(`${col} == ${c.min}`);
    else {
      if (Number.isFinite(c.min)) out.push(`${col} >= ${c.min}`);
      if (Number.isFinite(c.max)) out.push(`${col} <= ${c.max}`);
    }
  }
  return out.join(' and ');
}

/** What a group counts: everything, the knock-outs its players made, where they were knocked out, or another choice of events. */
export type Counts = 'all' | 'made' | 'lost' | 'other';

const KINDS: Record<'made' | 'lost', readonly EventKind[]> = { made: ['kill'], lost: ['death', 'destroyed', 'crash'] };

const eventCol = (schema: Schema): Column | null => schema.cols.find((c) => c.name === CANON.event && !!c.labels) ?? null;

/** The event values a choice stands for in this data; empty where it has none. */
export function eventsOf(what: 'made' | 'lost', schema: Schema): string[] {
  const col = eventCol(schema);
  if (!col) return [];
  return col.labels!.filter((l, i) => (KINDS[what] as readonly string[]).includes(col.canon ? (col.canon.kinds[col.canon.map[i]] ?? '') : l));
}

export function countsOf(conds: readonly Cond[] | null, schema: Schema): Counts {
  if (!conds) return 'other';
  const ev = eventCol(schema);
  const c = ev && conds.find((x) => x.column === ev.name);
  if (!c) return 'all';
  if (!('values' in c)) return 'other';
  const same = (want: string[]) => want.length > 0 && want.length === c.values.length && want.every((w) => c.values.includes(w));
  return same(eventsOf('made', schema)) ? 'made' : same(eventsOf('lost', schema)) ? 'lost' : 'other';
}

/** The conditions with another choice of what to count, the rest as it was. */
export function withCounts(conds: readonly Cond[], what: 'all' | 'made' | 'lost', schema: Schema): Cond[] {
  const ev = eventCol(schema);
  const rest = conds.filter((c) => c.column !== ev?.name);
  return what === 'all' || !ev ? rest : [{ column: ev.name, values: eventsOf(what, schema) }, ...rest];
}
