/**
 * How long a thing stays on screen after its data ends.
 *
 * Where the data says when things end - a row whose event is `despawn`,
 * `removed`, `left`... (War Thunder's converter ends every unit that is gone
 * with one) - that is the rule: a thing ends at its end row, and one without
 * an end row is there until the recording ends, however long the gaps
 * between its rows (an enemy only sent while seen, a wreck refreshed every
 * few seconds).
 *
 * Elsewhere a thing is held after its last row only a short gap scaled to
 * its own sample rate - three of its usual intervals, a quarter of a second
 * at least and three seconds at most - so a vehicle that is gone disappears
 * when its data does, and one whose next sample is merely late does not
 * blink. Never longer than the viewer's own lifetime setting.
 *
 * A munition (a bomb, rocket, missile, torpedo, shell or dropped load: its
 * kind or type column says so) is never held for long, whatever the data
 * says about ends: it is in flight from its first row to its last, its
 * impact or its end row, and gone at most `MUNITION_HOLD` after its last row
 * when the data ends it with no end row. A War Thunder bomb whose fall ends
 * without a despawn row stood frozen in the sky over the town for the rest
 * of the match (user test 2026-12-20).
 */

import type { Dataset } from '../state/types';
import { personRows, personRowsSteps } from './flight';
import { soon } from './slices';
import { positionRows } from './positionRows';
import { cell, rowReader } from './packed';
import { ANY_MATCH, byMatch, matchIdsOf } from './matchRows';

/** Seconds a thing is held past its last sample: bounds and how many of its intervals. */
export const MIN_HOLD = 0.25;
export const MAX_HOLD = 3;
export const HOLD_INTERVALS = 3;

/** Seconds at most a munition is held past its last row with no end row (`Ends.hold`). */
export const MUNITION_HOLD = 1;

/** A kind or type value that names a munition: War Thunder's `kind`, ACMI's `Weapon+Missile`, `Projectile+Shell`. */
export const MUNITION_KIND =
  /^(missile|rocket|bomb|guided[ _-]?bomb|cluster[ _-]?bomb|torpedo|payload|jettisoned|shell|bullet|projectile|weapon|munition|ordnance)s?$|(^|\+)(weapon|projectile|missile|rocket|bomb|torpedo|shell|bullet)(\+|$)/i;

/** Per person, whether its first row's kind or type names a munition (`MUNITION_KIND`); null when the data has no such column. */
export function munitionPersons(d: Dataset, firstRow: (p: number) => number): Uint8Array | null {
  // The kind or type column, and a unit's own kind where a person's units are told apart (`unitTracks.ts`:
  // a torpedo on its ship's rows has the ship's type).
  const cols = d.attrs.filter((a) => a.kind === 'category' && a.categories && /^(kind|type|class|object.?type|unit.?kind)$/i.test(a.name.trim()));
  const tests = cols
    .map((col) => ({ ids: rowReader(col), is: col.categories!.map((c) => MUNITION_KIND.test(c.trim())) }))
    .filter((c) => c.is.some((v) => v));
  if (!tests.length) return null;
  const persons = Math.max(1, d.personLabels.length);
  const out = new Uint8Array(persons);
  for (let p = 0; p < persons; p++) {
    const r = firstRow(p);
    if (r >= 0 && tests.some((c) => c.is[c.ids(r)])) out[p] = 1;
  }
  return out;
}

/**
 * Event labels that end a unit a person sent out (`unit_end`: a squadron gone, a torpedo's run over), there
 * and then. Unlike `REMOVED_EVENT` they do not make the data one that says when everything ends: the
 * owners (ships) are held as before.
 */
export const UNIT_END_EVENT = /^unit_end$/i;

/** Event labels that end a thing then and there. */
export const REMOVED_EVENT = /^(removed?|despawn(ed)?|deleted?|left|leave|left_?area|disconnect(ed)?|gone|end_of_life|eol)$/i;

export interface Ends {
  /** Per person, seconds held past its last row with no row after it; Infinity: until the next row, whenever (the data says when things end). */
  hold: Float32Array;
  /** Per person, the time of its end row; Infinity for none. */
  end: Float64Array;
  /**
   * The same of a person in each of the matches loaded together they are in (`endKey`), one clock for all: a unit gone
   * in one match lives on in another. Null where nobody is in two.
   */
  inMatch: Map<number, { hold: number; end: number }> | null;
  /** Whether the data says when things end. */
  explicit: boolean;
  /**
   * Per person, 1 for a unit: a thing with positions of its own. 0 for a name whose rows are all events somewhere
   * else (explosions, reloads, repairs: War Thunder's effect entities, named after a vehicle or none) or whose kind is
   * an effect: drawn as its events where and when they happen, never as a unit's figure moving between them.
   */
  unit: Uint8Array;
}

/** A kind of thing that is no unit: an effect at a place and time (`Ends.unit`). */
export const EFFECT_KIND = /^(effect|effects|fx|explosion|explosions|crater|decal|particle)$/i;

const cache = new WeakMap<Dataset, Ends>();

/** The middle of some intervals (sorts them). */
function median(v: number[]): number {
  if (!v.length) return NaN;
  v.sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** The hold for a thing sampled every `interval` seconds (NaN: one sample, never repeated). */
export function holdFor(interval: number): number {
  if (!Number.isFinite(interval) || interval <= 0) return MAX_HOLD;
  return Math.min(MAX_HOLD, Math.max(MIN_HOLD, HOLD_INTERVALS * interval));
}

const endKey = (e: Pick<Ends, 'hold'>, p: number, match: number): number => p + e.hold.length * match;

/** When a person ends in the match; Infinity for no end row. */
export function endIn(e: Ends, p: number, match: number): number {
  return e.inMatch?.get(endKey(e, p, match))?.end ?? e.end[p];
}

/** How long a person is shown past a row of it, in the match, with nothing after: `hold`, capped by the viewer's lifetime unless the data says when things end. */
export function holdLimit(e: Ends, p: number, lifetime: number, match = ANY_MATCH): number {
  const h = e.inMatch?.get(endKey(e, p, match))?.hold ?? e.hold[p];
  return h === Infinity ? Infinity : Math.min(lifetime, h);
}

/**
 * For the frame: `endsOf` once each person's rows are indexed, null while they are (a slice a frame, `data/slices.ts`
 * `soon`, the one job every asker shares). Asked for whole in the frame the Match tab opened with 17 matches, the
 * index held it 35 ms.
 */
export function endsSoon(d: Dataset): Ends | null {
  const hit = cache.get(d);
  if (hit) return hit;
  return soon(personRowsSteps, d) instanceof Promise ? null : endsOf(d);
}

/** Per person, when it ends and how long it is held (`Ends`). Worked out once a dataset. */
export function endsOf(d: Dataset): Ends {
  const hit = cache.get(d);
  if (hit) return hit;
  const persons = Math.max(1, d.personLabels.length);
  const hold = new Float32Array(persons).fill(MAX_HOLD);
  const end = new Float64Array(persons).fill(Infinity);
  const idx = personRows(d);
  const time = d.time;
  const inMatch: NonNullable<Ends['inMatch']> = new Map();
  const unit = new Uint8Array(persons).fill(1);
  const kindCol = d.attrs?.find((x) => x.kind === 'category' && x.categories && /^(kind|class)$/i.test(x.name.trim()));
  const effectKind = kindCol ? kindCol.categories!.map((c) => EFFECT_KIND.test(c.trim())) : null;
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  // An ACMI LeftArea carries its text after its kind: "LeftArea: Viper 1 has left".
  const removed = ev ? ev.categories!.map((c) => REMOVED_EVENT.test(c.trim()) || REMOVED_EVENT.test(c.split(': ')[0].trim())) : null;
  const explicit = !!removed && removed.some((v) => v);
  const unitEnd = ev ? ev.categories!.map((c) => UNIT_END_EVENT.test(c.trim())) : null;
  const { own, ids } = d.attrs ? positionRows(d) : { own: null, ids: null };
  if (idx && time) {
    const evIds = ev ? rowReader(ev) : null;
    const munition = munitionPersons(d, (p) => (idx.start[p + 1] > idx.start[p] ? idx.rows[idx.start[p]] : -1));
    const gaps: number[] = [];
    const matches = matchIdsOf(d);
    /** How the rows `a` to `b` of `rows` (one person's) end. */
    const ending = (rows: ArrayLike<number>, a: number, b: number, p: number): { hold: number; end: number } => {
      const last = rows[b - 1];
      // A unit's end row, among the rows of its last instant (a plane lost at the moment its squadron ends).
      if (unitEnd && evIds) {
        let k = b - 1;
        while (k > a && time[rows[k - 1]] === time[last] && !unitEnd[evIds(rows[k])]) k--;
        if (unitEnd[evIds(rows[k])]) return { end: time[rows[k]], hold: 0 };
      }
      // Its removal, anywhere among the rows of its last instant: who was shot down has their death written after it.
      if (removed && evIds) {
        let k = b - 1;
        while (k > a && !removed[evIds(rows[k])] && time[rows[k - 1]] === time[last]) k--;
        if (removed[evIds(rows[k])]) return { end: time[last], hold: 0 };
      }
      if (explicit && !(munition && munition[p])) return { end: Infinity, hold: Infinity };
      gaps.length = 0;
      let prev = NaN;
      // At most a few hundred intervals: the median of a long track settles long before its end.
      const stride = Math.max(1, Math.floor((b - a) / 400));
      for (let k = a; k < b; k += stride) {
        const r = rows[k];
        if (own && ids && !own[ids(r)]) continue;
        const tr = time[r];
        if (Number.isFinite(prev) && tr > prev) gaps.push((tr - prev) / stride);
        prev = tr;
      }
      const h = holdFor(median(gaps));
      return { end: Infinity, hold: munition && munition[p] ? Math.min(MUNITION_HOLD, h) : h };
    };
    for (let p = 0; p < persons; p++) {
      const a = idx.start[p];
      const b: number = idx.start[p + 1];
      if (b <= a) continue;
      // A unit has a position of its own (most have one in their first rows) and is no effect.
      if (effectKind && effectKind[cell(kindCol!, idx.rows[a])]) unit[p] = 0;
      else if (own && ids) {
        let any = false;
        for (let k = a; k < b && !any; k++) any = own[ids(idx.rows[k])] === 1;
        if (!any) unit[p] = 0;
      }
      const e = ending(idx.rows, a, b, p);
      hold[p] = e.hold;
      end[p] = e.end;
      const parts = matches.count ? byMatch(d, idx.rows.subarray(a, b)) : [];
      if (parts.length > 1) for (const rows of parts) inMatch.set(endKey({ hold }, p, matches.at(rows[0])), ending(rows, 0, rows.length, p));
    }
  }
  const out = { hold, end, inMatch: inMatch.size ? inMatch : null, explicit, unit };
  cache.set(d, out);
  return out;
}

/**
 * How long a track drawn from position keys alone is held past its last key
 * at `lastKey`: to its end row where it has one, until the next row where the
 * data says when things end, else its hold.
 */
export function holdAfterKeys(e: Ends, p: number, lastKey: number): number {
  if (Number.isFinite(e.end[p])) return Math.max(0, e.end[p] - lastKey);
  return e.hold[p];
}
