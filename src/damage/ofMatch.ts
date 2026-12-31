/**
 * A log of what happened to the units, of one match only: loaded together, matches run on one clock, and a player of
 * several of them is one person. Their card, their damage and their volleys are those of the match on show.
 */

import { ANY_MATCH, matchOfRow } from '../data/matchRows';
import type { Dataset } from '../state/types';
import type { VolleyLog } from '../salvo/volleys';
import type { DamageLog } from './model';
import { DamageEventsBuilder, type DamageEvents } from './events';

/** The log of each match asked for last: the panel, the card and its button ask for the same one. */
const damage = new WeakMap<DamageLog, { match: number; log: DamageLog }>();
const volleys = new WeakMap<VolleyLog, { match: number; log: VolleyLog }>();

/** The lists by person over a list of which only some are left; `moved`: where each one is now, -1 gone. */
function left(by: Map<number, number[]>, moved: Int32Array): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const [p, l] of by) {
    const kept = l.map((i) => moved[i]).filter((i) => i >= 0);
    if (kept.length) out.set(p, kept);
  }
  return out;
}

/** Those of a list on a row of the match, and where each one of the list is in it. */
function only<T extends { row: number }>(d: Dataset, list: readonly T[], match: number): { kept: T[]; moved: Int32Array } {
  const kept: T[] = [];
  const moved = Int32Array.from(list, (x) => (matchOfRow(d, x.row) === match ? kept.push(x) - 1 : -1));
  return { kept, moved };
}

/** The same of the events, which are columns. */
function eventsOnly(d: Dataset, list: DamageEvents, match: number): { kept: DamageEvents; moved: Int32Array } {
  let n = 0;
  const moved = Int32Array.from({ length: list.length }, (_, i) => (matchOfRow(d, list.rowAt(i)) === match ? n++ : -1));
  const kept = new DamageEventsBuilder(n);
  for (let i = 0; i < moved.length; i++) if (moved[i] >= 0) kept.push(list.at(i));
  return { kept: kept.finish(), moved };
}

/** The damage of one match (`matchRows.ts`); the log itself for all of them. */
export function damageOfMatch(d: Dataset, log: DamageLog, match: number): DamageLog {
  if (match === ANY_MATCH) return log;
  const had = damage.get(log);
  if (had?.match === match) return had.log;
  const events = eventsOnly(d, log.events, match);
  const notes = only(d, log.notes, match);
  const modules = only(d, log.moduleRows, match);
  const byRow = new Map<number, number>();
  for (const [row, i] of log.byRow) if (events.moved[i] >= 0) byRow.set(row, events.moved[i]);
  const out: DamageLog = {
    ...log,
    events: events.kept,
    notes: notes.kept,
    moduleRows: modules.kept,
    byVictim: left(log.byVictim, events.moved),
    byAttacker: left(log.byAttacker, events.moved),
    notesBy: left(log.notesBy, notes.moved),
    moduleRowsBy: left(log.moduleRowsBy, modules.moved),
    byRow,
  };
  damage.set(log, { match, log: out });
  return out;
}

/** The volleys of one match; the log itself for all of them. */
export function volleysOfMatch(d: Dataset, log: VolleyLog, match: number): VolleyLog {
  if (match === ANY_MATCH) return log;
  const had = volleys.get(log);
  if (had?.match === match) return had.log;
  const kept = log.volleys.filter((v) => matchOfRow(d, v.row) === match);
  const byPerson = new Map<number, typeof kept>();
  for (const [p, l] of log.byPerson) {
    const own = l.filter((v) => matchOfRow(d, v.row) === match);
    if (own.length) byPerson.set(p, own);
  }
  const out: VolleyLog = { ...log, volleys: kept, byPerson };
  volleys.set(log, { match, log: out });
  return out;
}
