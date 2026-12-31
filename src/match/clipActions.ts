/**
 * What each person does that their figure may have a clip for (`figures/clipWords.ts`): strikes, abilities, states
 * that hold them, from the table's own rows. Recorded moments only: where the table has every swing (`attack` rows) those
 * are shown, broken off ones as far as they came; else a strike is where it has its shot or its hit, and one that missed
 * is not seen.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import type { ClipAction } from '../figures/clipWords';
import { rowsOf } from '../state/lineage';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';
import type { Dataset } from '../state/types';
import { atLevel, type AbilityFacts } from './abilityShown';
import { abilityUsesSteps } from './abilityUses';
import { doingsSteps } from './doings';
import { statusSteps } from './statusSigns';
import { cell, rowReader } from '../data/packed';

export type ClipActions = Map<number, ClipAction[]>;

/** Hits this close together are one strike (it hit several, or in two rows). */
const ONE_STRIKE_S = 0.15;
/** Nothing with a clip reaches further from its moment than this. */
const REACH_S = 12;
const STEP_ROWS = 1 << 15;
const NONE: readonly ClipAction[] = [];

const cache = new WeakMap<object, ClipActions>();
const jobs = new WeakMap<object, SliceJob<ClipActions>>();

/** Every person's actions in time order once worked out, null while they are worked out a slice a frame. */
export function clipActionsSoon(d: Dataset, facts: (ability: string) => AbilityFacts | null): ClipActions | null {
  return sliced(cache, jobs, rowsOf(d), () => clipActionsSteps(d, facts)) ?? null;
}

export function* clipActionsSteps(d: Dataset, facts: (ability: string) => AbilityFacts | null): SliceJob<ClipActions> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const out: ClipActions = new Map();
  const add = (person: number, { match, ...x }: ClipAction) => {
    const a = match === ANY_MATCH ? x : { ...x, match };
    const l = out.get(person);
    if (l) l.push(a);
    else out.set(person, [a]);
  };
  const matchAt = matchIdsOf(d).at;
  const doings = yield* doingsSteps(d);
  for (const u of yield* abilityUsesSteps(d)) {
    if (u.kind !== 'ability' && u.kind !== 'item') continue;
    const f = facts(u.ability);
    // Held as long as recorded; the game's own length only where no end is.
    const until = u.until ?? (((n) => (n === null ? undefined : u.time + n))(atLevel(f?.channelTime, u.level)));
    const lasts = atLevel(f?.duration, u.level);
    const of = { match: matchAt(u.row), time: u.time, ability: u.ability, ...(u.begun && u.start !== null ? { from: u.start } : {}), ...(lasts !== null ? { active: u.time + lasts } : {}) };
    add(u.person, until === undefined ? { kind: 'cast', ...of } : { kind: 'channel', ...of, until });
  }
  // A cast broken off is seen as far as it came.
  for (const [person, begun] of doings.begun) for (const b of begun) if (b.stopped !== undefined && b.stopped > b.time) add(person, { match: b.match, kind: 'cast', time: b.time + (b.point > 0 ? b.point : Math.max(0.3, b.stopped - b.time)), from: b.time, stopped: b.stopped, ability: b.ability });
  for (const [person, swings] of doings.swings) for (const w of swings) add(person, { match: w.match, kind: 'attack', time: w.lands, ...(w.lands > w.time ? { from: w.time } : {}), ...(w.stopped !== undefined ? { stopped: w.stopped } : {}) });
  for (const [person, spans] of yield* statusSteps(d)) for (const s of spans) if (s.status === 'stunned' && s.to > s.from) add(person, { match: s.match, kind: 'stun', time: s.from, until: s.to });
  // Every swing is recorded, also one that missed: then a hit is no second one.
  yield* strikes(d, add, doings.hasSwings);
  for (const l of out.values()) l.sort((a, b) => a.time - b.time);
  cache.set(rowsOf(d), out);
  return out;
}

/** Shots as the table names them, or the hits of a plain strike: damage rows that name no ability or item. */
function* strikes(d: Dataset, add: (person: number, a: ClipAction) => void, swings: boolean): Generator<void, void, void> {
  const col = (name: string) => d.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name);
  const event = col('event');
  if (!event?.categories || !d.time || !d.personId) return;
  const shot = event.categories.map((c) => /^(attack|fire|shot|shoot|weapon_?fire)$/i.test(c.trim()) && !(swings && /^attack$/i.test(c.trim())));
  const damage = event.categories.map((c) => /^damage$/i.test(c.trim()));
  const text = col('text');
  // Only a table that names abilities at all can say that a hit was none.
  const plain = !swings && damage.some(Boolean) && event.categories.some((c) => /^ability$/i.test(c.trim())) && text?.categories ? text : null;
  if (!shot.some(Boolean) && !plain) return;
  const idx = yield* personRowsSteps(d);
  if (!idx) return;
  const ev = rowReader(event);
  const matchAt = matchIdsOf(d).at;
  let walked = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    const last = new Map<number, number>();
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const r = idx.rows[k];
      if (!shot[ev(r)] && !(plain && damage[ev(r)] && !(plain.categories![cell(plain, r)] ?? '').trim())) continue;
      const match = matchAt(r);
      if (d.time[r] - (last.get(match) ?? -Infinity) < ONE_STRIKE_S) continue;
      last.set(match, d.time[r]);
      add(p, { match, kind: 'attack', time: d.time[r] });
    }
  }
}

const parts = new WeakMap<readonly ClipAction[], Map<number, ClipAction[]>>();
/** The actions of one match out of a person's, kept: asked for every frame. */
function inMatch(all: readonly ClipAction[], match: number): readonly ClipAction[] {
  let m = parts.get(all);
  if (!m) parts.set(all, (m = new Map()));
  let l = m.get(match);
  if (!l) m.set(match, (l = all.filter((a) => a.match === match)));
  return l;
}

/** What of a person's actions in `match` may show at `t`; one still held from longer ago (a long stun) is found too. */
export function actionsAbout(all: readonly ClipAction[] | undefined, t: number, match = ANY_MATCH): readonly ClipAction[] {
  if (!all?.length) return NONE;
  const list = match === ANY_MATCH ? all : inMatch(all, match);
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (list[m].time < t - REACH_S) lo = m + 1;
    else hi = m;
  }
  let end = lo;
  while (end < list.length && list[end].time <= t + REACH_S) end++;
  const held = list.slice(Math.max(0, lo - 8), lo).filter((a) => Math.max(a.until ?? a.time, a.active ?? 0) > t);
  return held.length ? [...held, ...list.slice(lo, end)] : list.slice(lo, end);
}
