/**
 * Shots with and without an influence: for each influence that was on at some of a set of volleys and off at others,
 * how many volleys each way, their hits and the hits the model expected. Counted, never weighed: few volleys a side
 * say little, and the view says how many there are.
 */

import type { InfluenceSet } from './store';
import { shotInfluences } from './store';
import type { InfluenceSpan } from './types';

export interface ShotLike {
  session: number;
  person: number;
  targetPerson: number;
  time: number;
  /** NaN where unknown. */
  hits: number;
  hitsExpected: number;
}

export interface Tally {
  volleys: number;
  /** Over the volleys whose hits are known. */
  judged: number;
  hits: number;
  expected: number;
}

/** Fewer volleys than this on either side: the view says it is too few to tell anything from. */
export const FEW_VOLLEYS = 10;

export interface InfluenceCompare {
  id: string;
  /** Fewer than `FEW_VOLLEYS` judged volleys on one side (3 against 40): no difference may be read into it. */
  few: boolean;
  /** The first span seen of it: its name, kind, effect. */
  span: InfluenceSpan;
  with: Tally;
  without: Tally;
}

const tally = (): Tally => ({ volleys: 0, judged: 0, hits: 0, expected: 0 });

function add(t: Tally, v: ShotLike): void {
  t.volleys++;
  if (Number.isFinite(v.hits) && Number.isFinite(v.hitsExpected)) {
    t.judged++;
    t.hits += v.hits;
    t.expected += v.hitsExpected;
  }
}

/** The ids on at a volley: the shooter's own and the target's on shots fired at it, each once. */
export function influencesAtShot(set: InfluenceSet, v: ShotLike): Map<string, InfluenceSpan> {
  const { own, incoming } = shotInfluences(set, v.session, v.person, v.targetPerson, v.time);
  const out = new Map<string, InfluenceSpan>();
  for (const s of [...own, ...incoming]) if (!out.has(s.id)) out.set(s.id, s);
  return out;
}

/**
 * Whether a volley says anything of an influence: its match has its influences written down (`recorded` is not false),
 * or that influence itself. A match converted before its converter wrote them is on neither side.
 */
function tells(set: InfluenceSet, id: string, recorded: Recorded): (v: ShotLike) => boolean {
  const own = new Set<number>();
  for (const s of set.spans) if (s.id === id) for (const k of [s.session, ...(s.sessions ?? [])]) own.add(k);
  return (v) => recorded(v.session) !== false || own.has(v.session);
}

/** Whether a session's match has its influences written down and read; null where that is not known (`influenceStatus`). */
export type Recorded = (session: number) => boolean | null;
const UNKNOWN: Recorded = () => null;

/** Each influence on at some volleys and off at others, the one most often on first. */
export function compareVolleys(set: InfluenceSet, volleys: readonly ShotLike[], recorded: Recorded = UNKNOWN): InfluenceCompare[] {
  const at = volleys.map((v) => influencesAtShot(set, v));
  const seen = new Map<string, InfluenceSpan>();
  for (const m of at) for (const [id, s] of m) if (!seen.has(id)) seen.set(id, s);
  const out: InfluenceCompare[] = [];
  for (const [id, span] of seen) {
    const c: InfluenceCompare = { id, span, few: false, with: tally(), without: tally() };
    const told = tells(set, id, recorded);
    volleys.forEach((v, i) => told(v) && add(at[i].has(id) ? c.with : c.without, v));
    c.few = Math.min(c.with.judged, c.without.judged) < FEW_VOLLEYS;
    if (c.with.volleys && c.without.volleys) out.push(c);
  }
  return out.sort((a, b) => b.with.volleys - a.with.volleys || a.id.localeCompare(b.id));
}

/** The volleys with (`on`) or without an influence. */
export function volleysWith<T extends ShotLike>(set: InfluenceSet, volleys: readonly T[], id: string, on: boolean, recorded: Recorded = UNKNOWN): T[] {
  const told = tells(set, id, recorded);
  return volleys.filter((v) => told(v) && influencesAtShot(set, v).has(id) === on);
}
