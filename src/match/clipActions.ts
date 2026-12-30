/**
 * What each person does that their figure may have a clip for (`figures/clipWords.ts`): strikes, abilities, states
 * that hold them, from the table's own rows. Recorded moments only: a strike is shown where the table has its shot or
 * its hit, so one that missed is not seen.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import type { ClipAction } from '../figures/clipWords';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { atLevel, type AbilityFacts } from './abilityShown';
import { abilityUsesSteps } from './abilityUses';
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

export function* clipActionsSteps(d: Dataset, facts: (ability: string) => AbilityFacts | null): Generator<void, ClipActions, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const out: ClipActions = new Map();
  const add = (person: number, a: ClipAction) => {
    const l = out.get(person);
    if (l) l.push(a);
    else out.set(person, [a]);
  };
  for (const u of yield* abilityUsesSteps(d)) {
    if (u.kind !== 'ability' && u.kind !== 'item') continue;
    const channel = atLevel(facts(u.ability)?.channelTime, u.level);
    add(u.person, channel === null ? { kind: 'cast', time: u.time, ability: u.ability } : { kind: 'channel', time: u.time, until: u.time + channel, ability: u.ability });
  }
  for (const [person, spans] of yield* statusSteps(d)) for (const s of spans) if (s.status === 'stunned' && s.to > s.from) add(person, { kind: 'stun', time: s.from, until: s.to });
  yield* strikes(d, add);
  for (const l of out.values()) l.sort((a, b) => a.time - b.time);
  cache.set(rowsOf(d), out);
  return out;
}

/** Shots as the table names them, or the hits of a plain strike: damage rows that name no ability or item. */
function* strikes(d: Dataset, add: (person: number, a: ClipAction) => void): Generator<void, void, void> {
  const col = (name: string) => d.attrs.find((a) => a.kind === 'category' && a.name.trim().toLowerCase() === name);
  const event = col('event');
  if (!event?.categories || !d.time || !d.personId) return;
  const shot = event.categories.map((c) => /^(attack|fire|shot|shoot|weapon_?fire)$/i.test(c.trim()));
  const damage = event.categories.map((c) => /^damage$/i.test(c.trim()));
  const text = col('text');
  // Only a table that names abilities at all can say that a hit was none.
  const plain = damage.some(Boolean) && event.categories.some((c) => /^ability$/i.test(c.trim())) && text?.categories ? text : null;
  if (!shot.some(Boolean) && !plain) return;
  const idx = yield* personRowsSteps(d);
  if (!idx) return;
  const ev = rowReader(event);
  let walked = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    let last = -Infinity;
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const r = idx.rows[k];
      if (!shot[ev(r)] && !(plain && damage[ev(r)] && !(plain.categories![cell(plain, r)] ?? '').trim())) continue;
      if (d.time[r] - last < ONE_STRIKE_S) continue;
      last = d.time[r];
      add(p, { kind: 'attack', time: last });
    }
  }
}

/** What of a person's actions may show at `t`; one still held from longer ago (a long stun) is found too. */
export function actionsAbout(list: readonly ClipAction[] | undefined, t: number): readonly ClipAction[] {
  if (!list?.length) return NONE;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (list[m].time < t - REACH_S) lo = m + 1;
    else hi = m;
  }
  let end = lo;
  while (end < list.length && list[end].time <= t + REACH_S) end++;
  const held = list.slice(Math.max(0, lo - 8), lo).filter((a) => (a.until ?? a.time) > t);
  return held.length ? [...held, ...list.slice(lo, end)] : list.slice(lo, end);
}
