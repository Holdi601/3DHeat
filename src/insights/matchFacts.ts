/**
 * Facts of one match beside its kills, by the kind of data and no game's name:
 *
 *   story.objectives  who took how many of the objectives (towers, bosses, points), and the first
 *   story.alive       how many of a side were taken alive, where someone can be arrested
 *   story.lead        from when on a side stayed ahead in what its players gather (souls, worth, experience, level)
 *
 * Counted, not tested: one match says what happened in it, no more.
 */

import { CANON } from '../data/canonical';
import { cell, rowReader } from '../data/packed';
import type { AttributeColumn, Dataset } from '../state/types';
import { OBJECTIVE } from './conditions';
import type { InsightClaim } from './types';

export interface MatchFact {
  kind: 'objectives' | 'lead' | 'alive';
  /** The team it is about, and the other one (-1 where there is none). */
  team: number;
  other: number;
  params: Record<string, number | string>;
  evidence: Record<string, number | string>;
  claims: InsightClaim[];
  strength: number;
}

const STEP = 1 << 15;
/** What a side gathers over a match, the best column first. */
const GATHERED = [/^(souls|net.?worth|total.?gold)$/i, /^(xp|experience)$/i, /^(hero.?)?level$/i];
/** A planted bomb is one side's job, not something both sides take. */
const ONE_SIDED = /plant/i;
/** Taken prisoner, and having given up, as games name it. */
export const ARRESTED = /^(arrested|captured_alive|taken_prisoner)$/i;
const GAVE_UP = /^(surrender|surrendered)$/i;
/** Seconds between two looks at the score. */
const LOOK = 15;
/** Players of each side that must say what they have. */
const LEAST_PLAYERS = 3;

export const gatheredColumn = (ds: Dataset): AttributeColumn | null => {
  for (const re of GATHERED) {
    const a = ds.attrs.find((x) => !x.categories && re.test(x.name.trim()));
    if (a) return a;
  }
  return null;
};

export function* matchFacts(ds: Dataset, span: [number, number], teams: [number, number], inMatch: (r: number) => boolean): Generator<void, MatchFact[], void> {
  const out: MatchFact[] = [];
  const { time, teamId, personId } = ds;
  if (!time || !teamId || !personId) return out;
  const raw = ds.attrs.find((a) => /^event$/i.test(a.name.trim()) && a.categories);
  const names = raw ? raw.categories!.filter((c) => OBJECTIVE.test(c.trim()) && !ONE_SIDED.test(c)) : [];
  const want = raw ? raw.categories!.map((c) => names.includes(c)) : [];
  const event = raw ? rowReader(raw) : null;
  const col = gatheredColumn(ds);
  const [a, b] = teams;
  const side = (t: number): 0 | 1 | -1 => (t === a ? 0 : t === b ? 1 : -1);
  const taken: [number[], number[]] = [[], []];
  const looks = Math.max(1, Math.ceil((span[1] - span[0]) / LOOK));
  // Per player, what they had at each look (their last row up to it).
  const had = new Map<string, { side: number; at: Float64Array; when: Float64Array }>();
  const lifeless = (p: number) => ds.personLabels[p] ?? String(p);
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP === 0) yield;
    if (!inMatch(r)) continue;
    const s = side(teamId[r]);
    if (s === -1) continue;
    if (event && want[event(r)]) taken[s].push(time[r]);
    if (!col) continue;
    const v = cell(col, r);
    if (!(v === v)) continue;
    const key = `${s}|${lifeless(personId[r])}`;
    let h = had.get(key);
    if (!h) had.set(key, (h = { side: s, at: new Float64Array(looks).fill(NaN), when: new Float64Array(looks).fill(-Infinity) }));
    const i = Math.min(looks - 1, Math.max(0, Math.floor((time[r] - span[0]) / LOOK)));
    if (time[r] >= h.when[i]) [h.at[i], h.when[i]] = [v, time[r]];
  }
  const total = taken[0].length + taken[1].length;
  if (total >= 4) {
    const w: 0 | 1 = taken[0].length >= taken[1].length ? 0 : 1;
    const l = w ? 0 : 1;
    const first = taken.map((l) => Math.min(...l));
    const firstBy = first[0] <= first[1] ? 0 : 1;
    out.push({
      kind: 'objectives',
      team: teams[w],
      other: teams[l],
      params: { hits: taken[w].length, total, otherHits: taken[l].length, firstClock: first[firstBy] - span[0], firstBy: firstBy === w ? 'same' : 'other' },
      evidence: { objectives: total, taken: taken[w].length },
      claims: ([0, 1] as const).map((s) => ({ what: 'taken', events: names, eventColumn: raw!.name, team: teams[s], value: taken[s].length })),
      strength: 0.9,
    });
  }
  const players = [0, 1].map((s) => [...had.values()].filter((h) => h.side === s));
  if (col && Math.min(...players.map((p) => p.length)) >= LEAST_PLAYERS) {
    const sums = players.map((list) => {
      const sum = new Float64Array(looks);
      for (const h of list) {
        let last = 0;
        for (let i = 0; i < looks; i++) sum[i] += h.at[i] === h.at[i] ? (last = h.at[i]) : last;
      }
      return sum;
    });
    const end = looks - 1;
    const w = sums[0][end] >= sums[1][end] ? 0 : 1;
    const lead = sums[w][end] - sums[1 - w][end];
    let since = end;
    while (since > 0 && sums[w][since - 1] > sums[1 - w][since - 1]) since--;
    if (lead > 0.05 * sums[1 - w][end])
      out.push({
        kind: 'lead',
        team: teams[w],
        other: teams[1 - w],
        params: { column: col.name, fromClock: since ? (since + 1) * LOOK : 0, amount: Math.round(lead), mine: Math.round(sums[w][end]), theirs: Math.round(sums[1 - w][end]) },
        evidence: { atTheEnd: Math.round(sums[w][end]), otherAtTheEnd: Math.round(sums[1 - w][end]) },
        claims: [0, 1].map((s) => ({ what: 'gathered', column: col.name, team: teams[s], value: Math.round(sums[s][end]) })),
        strength: 0.9,
      });
  }
  if (raw?.categories!.some((c) => ARRESTED.test(c.trim()))) out.push(...(yield* takenAlive(ds, raw, inMatch)));
  return out;
}

/** Of each side in which someone was arrested: how many stayed alive to be. */
function* takenAlive(ds: Dataset, raw: AttributeColumn, inMatch: (r: number) => boolean): Generator<void, MatchFact[], void> {
  const { time, personId } = ds;
  const teamId = ds.teamId!;
  const event = rowReader(raw);
  const canon = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const kindOf = canon ? rowReader(canon) : null;
  const died = canon ? canon.categories!.indexOf('death') : -1;
  const arrest = raw.categories!.map((c) => ARRESTED.test(c.trim()));
  const quit = raw.categories!.map((c) => GAVE_UP.test(c.trim()));
  const of = new Map<number, { all: Set<number>; arrested: Set<number>; dead: Map<number, number>; quit: Map<number, number> }>();
  const first = (m: Map<number, number>, p: number, t: number) => m.set(p, Math.min(t, m.get(p) ?? Infinity));
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP === 0) yield;
    if (!inMatch(r)) continue;
    const s = of.get(teamId[r]) ?? of.set(teamId[r], { all: new Set(), arrested: new Set(), dead: new Map(), quit: new Map() }).get(teamId[r])!;
    const p = personId![r];
    s.all.add(p);
    const e = event(r);
    if (arrest[e]) s.arrested.add(p);
    else if (quit[e]) first(s.quit, p, time![r]);
    else if (kindOf && kindOf(r) === died) first(s.dead, p, time![r]);
  }
  const out: MatchFact[] = [];
  for (const [team, s] of of) {
    if (!s.arrested.size || !ds.teamLabels[team]?.trim()) continue;
    const alive = [...s.arrested].filter((p) => !s.dead.has(p)).length;
    const gaveUp = [...s.dead].filter(([p, t]) => (s.quit.get(p) ?? Infinity) < t).length;
    out.push({
      kind: 'alive',
      team,
      other: -1,
      params: { hits: alive, total: s.all.size, deaths: s.dead.size, gaveUp },
      evidence: { people: s.all.size, takenAlive: alive, died: s.dead.size },
      claims: [{ what: 'alive', team, eventColumn: raw.name, events: raw.categories!.filter((_, i) => arrest[i]), value: alive, of: s.all.size, dead: s.dead.size }],
      strength: 0.9,
    });
  }
  return out;
}
