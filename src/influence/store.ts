/**
 * Every influence of a dataset from every adapter, indexed by person: asked while the view draws (an adapter may answer
 * later), rebuilt only when an adapter hands back a new array.
 */

import type { Dataset } from '../state/types';
import { DEATH_EVENT, deathsSoon, type Deaths } from '../data/deaths';
import { rowReader } from '../data/packed';
import { sliced, type SliceJob } from '../data/slices';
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
  bySession: SessionDeaths | null;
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
export function endAtDeath(s: InfluenceSpan, deaths: Deaths | null, d?: Dataset | null, bySession?: SessionDeaths | null): InfluenceSpan {
  if (LASTING.has(s.kind)) return s;
  let to = s.to;
  if (to === null && s.person >= 0) {
    // A death of the same session (match, round) only: matches loaded together share the person and the clock.
    const own = bySession?.get(`${s.person}|${s.session}`);
    if (own) {
      for (const t of own) if (t >= s.from && (to === null || t < to)) to = t;
    } else if (deaths?.any && s.person + 1 < deaths.start.length && (!bySession || !d?.sessionId)) {
      const lo = d?.sessionStart && d.sessionId ? d.sessionStart[s.session] : -Infinity;
      const hi = d?.sessionEnd && d.sessionId ? d.sessionEnd[s.session] : Infinity;
      for (let k = deaths.start[s.person]; k < deaths.start[s.person + 1]; k++) {
        const t = deaths.from[k];
        if (t >= s.from && t >= lo && t <= hi && (to === null || t < to)) to = t;
      }
    }
  }
  if (to === s.to && !s.sessions) return s;
  const { sessions: _later, ...rest } = s;
  void _later;
  return { ...rest, to };
}

/** Each person's deaths by session (`person|session` -> times), from the death events; null without any. */
export type SessionDeaths = Map<string, number[]>;

const sessionDeathCache = new WeakMap<Dataset, SessionDeaths | null>();
const sessionDeathJobs = new WeakMap<Dataset, SliceJob<SessionDeaths | null>>();

function* sessionDeathSteps(d: Dataset): SliceJob<SessionDeaths | null> {
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  if (!ev || !d.personId || !d.time) return null;
  const death = ev.categories!.map((c) => DEATH_EVENT.test(c.trim()));
  if (!death.some(Boolean)) return null;
  const ids = rowReader(ev);
  const out: SessionDeaths = new Map();
  for (let r0 = 0; r0 < d.count; r0 += 1 << 16) {
    const end = Math.min(d.count, r0 + (1 << 16));
    for (let r = r0; r < end; r++) {
      if (!death[ids(r)]) continue;
      const key = `${d.personId[r]}|${d.sessionId ? d.sessionId[r] : 0}`;
      const list = out.get(key);
      if (list) list.push(d.time[r]);
      else out.set(key, [d.time[r]]);
    }
    yield;
  }
  return out;
}

/** The death events by person and session: undefined while being read. */
function sessionDeaths(d: Dataset): SessionDeaths | null | undefined {
  return sliced(sessionDeathCache, sessionDeathJobs, d, () => sessionDeathSteps(d));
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
  const open = answers.some((a) => a?.some((s) => s.to === null && !LASTING.has(s.kind)));
  const deaths = open ? deathsSoon(d) : null;
  const bySession = open ? sessionDeaths(d) : null;
  if (open && (deaths === null || bySession === undefined)) partial = true;
  const had = held.get(d);
  if (had && had.deaths === deaths && had.bySession === (bySession ?? null) && had.answers.length === answers.length && had.answers.every((a, i) => a === answers[i])) {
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
    for (const s of a ?? []) if (written[i] || !fromRows.has(`${s.session}|${s.person}|${s.id}`)) spans.push(endAtDeath(s, deaths, d, bySession ?? null));
  });
  const byPerson = new Map<number, InfluenceSpan[]>();
  for (const s of spans) {
    const list = byPerson.get(s.person);
    if (list) list.push(s);
    else byPerson.set(s.person, [s]);
  }
  for (const list of byPerson.values()) list.sort((a, b) => a.from - b.from);
  const set: InfluenceSet = { spans, byPerson, partial };
  held.set(d, { answers, deaths, bySession: bySession ?? null, set });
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

/** Kinds marked on the timeline: moments that come and go (not the states that change every second, not fitted items). */
const MARKED = new Set(['consumable', 'damage', 'crew', 'status', 'load', 'instruction', 'buff']);
/** One that began more often than this on a unit is no moment to jump to. */
const OFTEN = 60;

/**
 * The timeline's influence marks of a unit (its persons) in `session` (-1: all): where each influence that comes and
 * goes began, and whether it helped or hindered. Fitted items (on from the start) and frequent states (crouched,
 * scoped) are left out: they would cover the bar. So is one that comes and goes all match long (a hero's boots switched
 * on hundreds of times).
 */
export function influenceMarks(set: InfluenceSet, persons: readonly number[], session: number): { time: number; effect: number }[] {
  const out: { time: number; effect: number }[] = [];
  for (const p of persons) {
    const spans = set.byPerson.get(p) ?? [];
    const often = new Map<string, number>();
    // In one match: a consumable used three times in each of a hundred battles is no such thing.
    const key = (s: InfluenceSpan) => `${s.session}|${s.id}`;
    for (const s of spans) often.set(key(s), (often.get(key(s)) ?? 0) + 1);
    for (const s of spans) {
      if (!MARKED.has(s.kind) || often.get(key(s))! > OFTEN || (session >= 0 && s.session !== session)) continue;
      out.push({ time: s.from, effect: s.effect });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}
