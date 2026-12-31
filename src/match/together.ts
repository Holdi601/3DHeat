/**
 * Matches that play at the same time - all of a map's, dropped on the view together, or rounds overlaid - and whose
 * explosions, shots, grenade effects and fires are drawn then.
 *
 * With 43 matches on one map there were 96 detonations a second, and explosions somewhere in the view from the first
 * second to the last (2026-12-21): the picture said nothing any more. So by default a load that plays more than
 * `ALL_UP_TO` matches at once shows the effects of one of them: that of the unit followed or selected. The viewer
 * can have all, and the view says whose are shown (`ui/replay/EffectScope.tsx`). Every game, both render paths.
 */

import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { keptReader, type RowRead } from '../data/packed';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { sessionsAreLives } from '../data/sessions';
import { matchColumn } from './matches';
import { isOverlay } from './overlay';

/** 'auto': one as soon as somebody is followed or selected, else all while few matches play at once; 'one': the followed or selected unit's match; 'all'. */
export type EffectScope = 'auto' | 'one' | 'all';
export const EFFECT_SCOPES: readonly EffectScope[] = ['auto', 'one', 'all'];
/** So many matches at once still read with all their effects, while nobody is followed. */
export const ALL_UP_TO = 3;

/** Which match's effects are drawn: every one, none (many play and no unit says which), else its index. */
export const SCOPE_ALL = -1;
export const SCOPE_NONE = -2;

export interface Together {
  /** Each row's match; null: the data is one. */
  ids: RowRead | null;
  labels: string[];
  /** The most matches that play at one moment. */
  atOnce: number;
  /** Each person's match; -1: rows in several. */
  ofPerson: Int32Array;
}

/** The column that says which match a row is of, as the replay plays them: sessions (that are no lives), an overlay's groups, a match column. */
export function matchIds(d: Dataset): { ids: RowRead; labels: string[] } | null {
  // (Past a number of sessions their labels are not kept.)
  if (d.sessionId && d.sessionLabels?.length !== 1 && !sessionsAreLives(d)) return { ids: keptReader({ data: d.sessionId }), labels: d.sessionLabels ?? [] };
  const name = isOverlay(d) && d.attrs.some((a) => a.name === 'session' && a.kind === 'category') ? 'session' : matchColumn(d);
  const a = name ? d.attrs.find((x) => x.name === name && x.kind === 'category') : undefined;
  // The empty word every column of words has is no match.
  return a?.categories && a.categories.filter((c) => c.trim()).length > 1 ? { ids: keptReader(a), labels: a.categories } : null;
}

const STEP = 1 << 17;
const cache = new WeakMap<object, Together>();
const jobs = new WeakMap<object, SliceJob<Together>>();

export function* togetherSteps(d: Dataset): SliceJob<Together> {
  const of = new Int32Array(Math.max(1, d.personLabels.length)).fill(-2);
  const m = d.series ? null : matchIds(d);
  if (!m || !d.time) return { ids: null, labels: [], atOnce: 1, ofPerson: of.fill(0) };
  let n = m.labels.length;
  if (!n) for (let r = 0; r < d.count; r++) n = Math.max(n, m.ids(r) + 1);
  const start = new Float64Array(n).fill(Infinity);
  const end = new Float64Array(n).fill(-Infinity);
  for (let r = 0; r < d.count; r++) {
    if (r % STEP === STEP - 1) yield;
    const g = m.ids(r);
    const t = d.time[r];
    if (t < start[g]) start[g] = t;
    if (t > end[g]) end[g] = t;
    if (!d.personId) continue;
    const p = d.personId[r];
    if (of[p] === -2) of[p] = g;
    else if (of[p] !== g) of[p] = -1;
  }
  yield;
  // The most at one moment: the starts and ends in order, an end before a start of the same time.
  const marks: [number, number][] = [];
  for (let g = 0; g < n; g++) if (end[g] >= start[g]) marks.push([start[g], 1], [end[g], -1]);
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let atOnce = 1;
  for (const [, k] of marks) atOnce = Math.max(atOnce, (now += k));
  return { ids: m.ids, labels: m.labels, atOnce, ofPerson: of };
}

/** `togetherSteps` worked out within the frames' share of time; null until it is known. */
export function togetherSoon(d: Dataset): Together | null {
  const key = rowsOf(d);
  const hit = cache.get(key);
  if (hit) return hit;
  if (sliceLeft() <= 0) {
    markSlicePending();
    return null;
  }
  let g = jobs.get(key);
  if (!g) jobs.set(key, (g = togetherSteps(d)));
  const r = runSlice(g);
  if (!r) {
    markSlicePending();
    return null;
  }
  jobs.delete(key);
  cache.set(key, r.value);
  return r.value;
}

/** What is known already, no work done (for the panels, which ask while they draw). */
export function togetherKnown(d: Dataset): Together | null {
  return cache.get(rowsOf(d)) ?? null;
}

/**
 * Whose effects are drawn: `SCOPE_ALL`, `SCOPE_NONE` or a match's index. `session`: the one match played alone
 * (-1: all). `person`: the followed or selected unit's, -1 for none; `row`: one of its rows now, for a person the
 * data has in several matches.
 */
export function effectScopeOf(m: Together | null, scope: EffectScope, session: number, person: number, row = -1): number {
  if (!m) return SCOPE_NONE;
  if (!m.ids || session >= 0 || scope === 'all' || (scope === 'auto' && m.atOnce <= (person < 0 ? ALL_UP_TO : 1))) return SCOPE_ALL;
  if (person < 0) return m.atOnce > 1 ? SCOPE_NONE : SCOPE_ALL;
  const g = m.ofPerson[person] ?? -1;
  return g >= 0 ? g : row >= 0 ? m.ids(row) : SCOPE_NONE;
}
