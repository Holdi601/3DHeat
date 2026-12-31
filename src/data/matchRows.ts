/**
 * Which match a row is of, for whatever is kept a person and looked up by the time: loaded together, matches run on
 * one clock, so a player of two of them is dead in the one, reloads in it or is stunned in it while they walk about in
 * the other. What is kept says its match beside its time, and who asks says the match of the row they draw.
 */

import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { matchColumn } from './matchColumn';
import { keptReader, type RowRead } from './packed';

/** No match in particular: the data is one, or nobody says which. */
export const ANY_MATCH = -1;

export interface MatchIds {
  at: RowRead;
  /** How many there are; 0: the data is one, and `at` says `ANY_MATCH`. */
  count: number;
}

const ONE: MatchIds = { at: () => ANY_MATCH, count: 0 };
const cache = new WeakMap<object, MatchIds>();

/** The match of each row: the match column's, else the session's. */
export function matchIdsOf(d: Dataset): MatchIds {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const column = matchColumn(d);
  const a = column ? d.attrs.find((x) => x.name === column) : null;
  const count = a ? a.categories!.length : (d.sessionLabels?.length ?? 0);
  const out = count < 2 ? ONE : a ? { at: keptReader(a), count } : d.sessionId ? { at: keptReader({ data: d.sessionId }), count } : ONE;
  cache.set(rowsOf(d), out);
  return out;
}

/** The match of a row; `ANY_MATCH` for none, or where the data is one. */
export function matchOfRow(d: Dataset, row: number): number {
  return row < 0 ? ANY_MATCH : matchIdsOf(d).at(row);
}

/**
 * Whose a row is, for what goes on from one of a person's rows to the next: the person, of each match on its own where
 * several are loaded. Numbers below `count`; the persons themselves where the data is one match.
 */
export function whoseRows(d: Pick<Dataset, 'personId' | 'personLabels'> & Partial<Dataset>): { at: RowRead; count: number } {
  const pid = d.personId!;
  const persons = Math.max(1, d.personLabels?.length ?? 1);
  const ids = d.attrs ? matchIdsOf(d as Dataset) : ONE;
  if (!ids.count) return { at: (r) => pid[r], count: persons };
  return { at: (r) => pid[r] + persons * ids.at(r), count: persons * ids.count };
}

/** `whoseRows` as a column, for a pass that takes one: the persons' own where the data is one match. */
export function whoseColumn(d: Dataset): { data: ArrayLike<number> | null; count: number } {
  const { at, count } = d.personId ? whoseRows(d) : { at: null, count: 1 };
  if (!at || !matchIdsOf(d).count) return { data: d.personId, count };
  const data = new Uint32Array(d.count);
  for (let r = 0; r < data.length; r++) data[r] = at(r);
  return { data, count };
}

/** A person's rows taken apart by match, each in the order they were; as they are where the data is one. */
export function byMatch(d: Dataset, rows: Uint32Array): Uint32Array[] {
  const ids = matchIdsOf(d);
  if (!ids.count || !rows.length) return [rows];
  const lists = new Map<number, number[]>();
  for (const r of rows) {
    const m = ids.at(r);
    const l = lists.get(m);
    if (l) l.push(r);
    else lists.set(m, [r]);
  }
  return lists.size < 2 ? [rows] : [...lists.values()].map((l) => Uint32Array.from(l));
}

const bySession = new WeakMap<object, Int32Array>();

/** The match each session is of, by its first row (`ANY_MATCH`: none); null where the data is one match or names no sessions. */
export function matchOfSessions(d: Dataset): Int32Array | null {
  const ids = matchIdsOf(d);
  const s = d.sessionId;
  if (!ids.count || !s) return null;
  const hit = bySession.get(rowsOf(d));
  if (hit) return hit;
  const out = new Int32Array(d.sessionLabels.length).fill(ANY_MATCH);
  let left = out.length;
  // One without rows is not looked for through all of them.
  if (d.sessionRows) for (let i = 0; i < out.length; i++) if (d.sessionRows[i] === 0) left--;
  for (let r = 0; r < d.count && left > 0; r++) {
    if (out[s[r]] !== ANY_MATCH) continue;
    out[s[r]] = ids.at(r);
    left--;
  }
  bySession.set(rowsOf(d), out);
  return out;
}

/** The match a session is of; `ANY_MATCH` for all of them (-1). */
export function matchOfSession(d: Dataset, session: number): number {
  return session < 0 ? ANY_MATCH : (matchOfSessions(d)?.[session] ?? ANY_MATCH);
}
