/**
 * Every influence of a dataset from every adapter, indexed by person: asked while the view draws (an adapter may answer
 * later), rebuilt only when an adapter hands back a new array.
 */

import type { Dataset } from '../state/types';
import { deathsSoon, type Deaths } from '../data/deaths';
import { influenceSources, type InfluenceSpan } from './types';

export interface InfluenceSet {
  spans: readonly InfluenceSpan[];
  /** Person -> their spans, by start. */
  byPerson: Map<number, InfluenceSpan[]>;
  /** Whether some adapter has not answered yet: more may come. */
  partial: boolean;
}

export const EMPTY_INFLUENCES: InfluenceSet = { spans: [], byPerson: new Map(), partial: false };

interface Held {
  answers: (readonly InfluenceSpan[] | null)[];
  deaths: Deaths | null;
  set: InfluenceSet;
}

const held = new WeakMap<Dataset, Held>();

/**
 * Kinds that stay with the unit over a death or into the match's later rounds: what is fitted or learnt. Everything
 * else (stance, scope, status, damage, movement, load, recoil, consumables) ends with the life or the round.
 */
export const LASTING: ReadonlySet<string> = new Set(['upgrade', 'skill', 'signal', 'equipment']);

/**
 * "Open" in a row means still on when the unit died or the file ended, never "to the end of the match": an open span
 * of a state ends at the unit's first death after it began, and is not carried into later rounds. Fitted and learnt
 * kinds stay. A copy where it changes; the adapter's span otherwise.
 */
export function endAtDeath(s: InfluenceSpan, deaths: Deaths | null): InfluenceSpan {
  if (LASTING.has(s.kind)) return s;
  let to = s.to;
  if (to === null && deaths?.any && s.person >= 0 && s.person + 1 < deaths.start.length) {
    for (let k = deaths.start[s.person]; k < deaths.start[s.person + 1]; k++) {
      if (deaths.from[k] >= s.from && (to === null || deaths.from[k] < to)) to = deaths.from[k];
    }
  }
  if (to === s.to && !s.sessions) return s;
  const { sessions: _later, ...rest } = s;
  void _later;
  return { ...rest, to };
}
/** The adapters reading what a converter wrote. */
const WRITTEN = new Set(['rows', 'side file']);

/** The dataset's influences for this frame. Call while drawing, never inside a load. */
export function influencesOf(d: Dataset | null): InfluenceSet {
  if (!d) return EMPTY_INFLUENCES;
  const sources = influenceSources();
  const answers: (readonly InfluenceSpan[] | null)[] = [];
  let partial = false;
  for (const [, adapter] of sources) {
    const a = adapter(d);
    if (a === undefined) partial = true;
    answers.push(a ?? null);
  }
  // Who died when: an open span of a state ends at its unit's death (`endAtDeath`).
  const deaths = answers.some((a) => a?.some((s) => s.to === null || s.sessions)) ? deathsSoon(d) : null;
  if (deaths === null && answers.some((a) => a?.some((s) => s.to === null && !LASTING.has(s.kind)))) partial = true;
  const had = held.get(d);
  if (had && had.deaths === deaths && had.answers.length === answers.length && had.answers.every((a, i) => a === answers[i])) {
    if (had.set.partial !== partial) had.set = { ...had.set, partial };
    return had.set;
  }
  // A game whose converter writes rows for an id (side file, or rows of an older table) wins over an adapter making
  // the same id from state columns.
  const fromRows = new Set<string>();
  const written = sources.map(([name]) => WRITTEN.has(name));
  answers.forEach((a, i) => {
    if (written[i]) for (const s of a ?? []) fromRows.add(`${s.session}|${s.person}|${s.id}`);
  });
  const spans: InfluenceSpan[] = [];
  answers.forEach((a, i) => {
    for (const s of a ?? []) if (written[i] || !fromRows.has(`${s.session}|${s.person}|${s.id}`)) spans.push(endAtDeath(s, deaths));
  });
  const byPerson = new Map<number, InfluenceSpan[]>();
  for (const s of spans) {
    const list = byPerson.get(s.person);
    if (list) list.push(s);
    else byPerson.set(s.person, [s]);
  }
  for (const list of byPerson.values()) list.sort((a, b) => a.from - b.from);
  const set: InfluenceSet = { spans, byPerson, partial };
  held.set(d, { answers, deaths, set });
  return set;
}

/** Whether a span was on at time `t` (an open span runs to the end). */
export const activeAt = (s: InfluenceSpan, t: number): boolean => s.from <= t && (s.to === null || t < s.to);

/**
 * What was on for a shot fired by `shooter` at `target` at time `t`: the shooter's own influences on their shots and
 * the target's on shots fired at it. `session` keeps several matches apart.
 */
export function shotInfluences(set: InfluenceSet, session: number, shooter: number, target: number, t: number): { own: InfluenceSpan[]; incoming: InfluenceSpan[] } {
  const pick = (person: number, on: 'own' | 'incoming') => unitInfluencesAt(set, person, session, t).filter((s) => s.on === on);
  return { own: shooter >= 0 ? pick(shooter, 'own') : [], incoming: target >= 0 ? pick(target, 'incoming') : [] };
}

/**
 * What was on for `person` at `t` in `session` (-1: the data has no sessions). Rounds and matches loaded together share
 * the person and one clock, so a span of another session is not this one's. A span of the first session that holds for
 * the whole match (fitted items written once at the start, `session` = round 1) counts in the later rounds of the same
 * match: it lists them in `sessions`.
 */
export function unitInfluencesAt(set: InfluenceSet, person: number, session: number, t: number): InfluenceSpan[] {
  return (set.byPerson.get(person) ?? []).filter((s) => (session < 0 || s.session === session || !!s.sessions?.includes(session)) && activeAt(s, t));
}
