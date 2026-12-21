/**
 * When things are dead: from the moment the data says a unit died until it
 * is alive again (a respawn) or gone, so its figure, dart and symbol can be
 * drawn as a wreck in between.
 *
 * What says so, in any dataset:
 * - an alive column (`alive`, `isAlive`): 0 from the death on, 1 while alive
 *   (War Thunder's converter keeps a wreck at 0 until the game removes it);
 * - a health column (`health`, `hp`) on a thing's own position rows: 0 or
 *   less is dead, more is alive (a game that samples its dead players);
 * - an event row at the thing itself whose label is a death (`death`,
 *   `dead`, `killed`, `destroyed`; ACMI's Destroyed), ended by a spawn-like
 *   event (`spawn`, `respawn`, `revive`) or by an alive or healthy row more
 *   than `SETTLE` seconds later;
 * - where the data counts rounds (`round`), a death lasts until the person's
 *   first row of another round: Siege's recordings say who died and never who
 *   is back, so everyone was a black wreck from their first death to the
 *   match's end. Removal ends the thing itself
 *   (`despawn.ts`), so a wreck shows until its unit is gone.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { personRowsSteps } from './flight';
import { positionRows } from '../figures/motion';
import { rowsOf } from '../state/lineage';
import { sliced, type SliceJob } from './slices';

export const DEATH_EVENT = /^(death|dead|died|killed|destroyed|player_death|hasbeendestroyed)$/i;
export const REVIVE_EVENT = /^(spawn(ed)?|respawn(ed)?|revived?|resurrect(ed)?)$/i;
const ALIVE_COLUMN = /^(alive|is_?alive)$/i;
const ROUND_COLUMN = /^round$/i;
const HEALTH_COLUMN = /^(health|hp|hit_?points)$/i;
/** Seconds after a death in which an alive row does not count: a sample taken the same moment as the death. */
export const SETTLE = 0.1;

export interface Deaths {
  /** Per person, where its dead spans start in `from` and `to`; `start[p + 1]` where they end. */
  start: Int32Array;
  /** When each span starts: the death. */
  from: Float64Array;
  /** When it ends: alive again; Infinity for dead to the end. */
  to: Float64Array;
  /** Whether anyone dies. */
  any: boolean;
}

const cache = new WeakMap<Dataset, Deaths>();

/** A category label as a number: yes or no, a number written out, NaN for neither. */
function labelValue(label: string | undefined): number {
  const l = (label ?? '').trim();
  if (/^(1|true|yes|alive)$/i.test(l)) return 1;
  if (/^(0|false|no|dead)$/i.test(l)) return 0;
  const v = Number(l);
  return l !== '' && Number.isFinite(v) ? v : NaN;
}

/**
 * A column's values as numbers by row: a category's labels read once each
 * (`labelValue`). Read row by row, the label tests took a battle's deaths a
 * quarter of a second.
 */
function reader(a: AttributeColumn): (r: number) => number {
  if (a.kind === 'category') {
    const values = (a.categories ?? []).map(labelValue);
    const ids = a.data as Uint32Array;
    return (r) => values[ids[r]] ?? NaN;
  }
  const data = a.data;
  return (r) => data[r];
}

/** Per person, when it is dead (`Deaths`). Worked out once a dataset. */
export function deathsOf(d: Dataset): Deaths {
  return drain(deathsSteps(d));
}

const jobs = new WeakMap<Dataset, SliceJob<Deaths>>();

/**
 * `deathsOf` for the frame: the deaths once worked out, null while they are worked out a slice a frame. Made whole in
 * the frame the figures were first drawn in, a battle's took 80-95 ms (a dropped frame right after a load).
 */
export function deathsSoon(d: Dataset): Deaths | null {
  return sliced(cache, jobs, rowsOf(d), () => deathsSteps(d)) ?? null;
}

/** Rows a step of the sliced work goes through, about (`deathsSteps`, `ghostRowsSteps`). */
const STEP_ROWS = 1 << 15;

/** Runs a generator to its end. */
function drain<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `deathsOf` in steps of a fraction of a millisecond, for work spread over frames (`data/slices.ts`). */
export function* deathsSteps(d: Dataset): Generator<void, Deaths, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const persons = Math.max(1, d.personLabels.length);
  const none: Deaths = { start: new Int32Array(persons + 1), from: new Float64Array(0), to: new Float64Array(0), any: false };
  const alive = d.attrs.find((a) => ALIVE_COLUMN.test(a.name.trim())) ?? null;
  const health = d.attrs.find((a) => a.kind === 'number' && HEALTH_COLUMN.test(a.name.trim())) ?? null;
  const round = d.attrs.find((a) => ROUND_COLUMN.test(a.name.trim())) ?? null;
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const death = ev ? ev.categories!.map((c) => DEATH_EVENT.test(c.trim())) : null;
  const revive = ev ? ev.categories!.map((c) => REVIVE_EVENT.test(c.trim())) : null;
  const time = d.time;
  if (!d.personId || !time || (!alive && !health && !(death && death.some(Boolean)))) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const idx = yield* personRowsSteps(d);
  if (!idx) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const { own, ids } = positionRows(d);
  const evIds = ev ? (ev.data as Uint32Array) : null;
  const aliveAt = alive ? reader(alive) : null;
  // The round a row is of, a number or its label's place in the list; NaN for none.
  const roundIds = round?.data ?? null;
  const roundAt = roundIds ? (r: number) => (round!.kind === 'category' && !(round!.categories?.[roundIds[r]] ?? '').trim() ? NaN : roundIds[r]) : null;
  const P: number[] = [];
  const F: number[] = [];
  const T: number[] = [];
  let done = 0;
  for (let p = 0; p < persons; p++) {
    let since = NaN;
    let diedIn = NaN;
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      // A step is rows, not people: one person of a hundred matches (a player's name across them) is
      // millions of rows, and a step of them all took 39 ms of a frame (FB12-D1, 165 CS2 matches).
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[k];
      const t = time[r];
      const e = evIds ? evIds[r] : -1;
      let state = aliveAt ? aliveAt(r) : NaN;
      if (Number.isNaN(state) && health && (!own || !ids || own[ids[r]])) state = health.data[r];
      if (Number.isNaN(since)) {
        if ((death && e >= 0 && death[e]) || state <= 0) {
          since = t;
          diedIn = roundAt ? roundAt(r) : NaN;
        }
      } else if ((revive && e >= 0 && revive[e]) || (state > 0 && t > since + SETTLE) || (roundAt && !(state <= 0) && t > since + SETTLE && Math.abs(roundAt(r) - diedIn) > 0)) {
        P.push(p);
        F.push(since);
        T.push(t);
        since = NaN;
      }
    }
    if (!Number.isNaN(since)) {
      P.push(p);
      F.push(since);
      T.push(Infinity);
    }
  }
  if (!P.length) {
    cache.set(rowsOf(d), none);
    return none;
  }
  // The spans are in person order already.
  const start = new Int32Array(persons + 1);
  for (const p of P) start[p + 1]++;
  for (let p = 0; p < persons; p++) start[p + 1] += start[p];
  const out: Deaths = { start, from: Float64Array.from(F), to: Float64Array.from(T), any: true };
  cache.set(rowsOf(d), out);
  return out;
}

/** When person `p` died, if dead at `t` (the start of the dead span `t` is in); NaN alive. */
export function deadSince(e: Deaths, p: number, t: number): number {
  if (!e.any) return NaN;
  for (let k = e.start[p]; k < e.start[p + 1]; k++) if (t >= e.from[k] && t < e.to[k]) return e.from[k];
  return NaN;
}

/** Whether person `p` is dead at `t`. */
export function deadAt(e: Deaths, p: number, t: number): boolean {
  if (!e.any) return false;
  for (let k = e.start[p]; k < e.start[p + 1]; k++) if (t >= e.from[k] && t < e.to[k]) return true;
  return false;
}

/**
 * A dead span packed for the GPU tracks as two 16-bit steps across the
 * track's keys, first to last: the death (bits 0-15) and the return to life
 * (bits 16-31), each as 1 + 65534 x the fraction, 0 for none. The shader
 * compares the playhead's own fraction of the keys with them; a death after
 * the last key counts from the last key (the time it is held past it).
 */
export function packDeadSpan(from: number, to: number, first: number, last: number): number {
  if (!Number.isFinite(from) || from >= to) return 0;
  const span = last - first;
  const q = (t: number) => 1 + Math.round(Math.max(0, Math.min(1, span > 0 ? (t - first) / span : t > first ? 1 : 0)) * 65534);
  const a = q(from);
  const b = Number.isFinite(to) && to <= last ? q(to) : 0;
  return (a | (b << 16)) >>> 0;
}

/** `packDeadSpan` at a fraction of the track's keys: whether it is dead there. The shaders' test. */
export function deadInSpan(packed: number, frac: number): boolean {
  const a = packed & 0xffff;
  if (!a) return false;
  const b = packed >>> 16;
  return frac >= (a - 1) / 65534 && (b === 0 || frac < (b - 1) / 65534);
}

/** Person `p`'s last dead span: the one the GPU tracks carry ([from, to]); null for none. */
export function lastDeadSpan(e: Deaths, p: number): [number, number] | null {
  const b = e.start[p + 1];
  return b > e.start[p] ? [e.from[b - 1], e.to[b - 1]] : null;
}

/**
 * Rows that are not what they seem once a unit is dead, marked 1, so a count
 * of deaths, of time spent or of where people went is not inflated by them:
 *
 * - every death row of a dead span after its first: War Thunder writes one
 *   `death` row and one or more `dead` rows for one destruction (a falling
 *   aircraft's wreck adds a `dead` row each time it hits something), and both
 *   say "death" - one destruction counted four or ten times;
 * - the wreck's own position rows while it is dead (an alive column at 0
 *   until the game removes it): a wreck is nobody standing there.
 *
 * Other rows inside a dead span stay (a kill credited after its shooter died
 * is still that shooter's kill). Null when nobody dies or the data has no
 * people. Worked out once a dataset.
 */
const ghostCache = new WeakMap<Dataset, Uint8Array | null>();

export function ghostRows(d: Dataset): Uint8Array | null {
  return drain(ghostRowsSteps(d));
}

/** `ghostRows` in steps of a fraction of a millisecond, for work spread over frames (`data/slices.ts`). */
export function* ghostRowsSteps(d: Dataset): Generator<void, Uint8Array | null, void> {
  if (ghostCache.has(rowsOf(d))) return ghostCache.get(rowsOf(d))!;
  const spans = yield* deathsSteps(d);
  const idx = spans.any ? yield* personRowsSteps(d) : null;
  const time = d.time;
  if (!spans.any || !idx || !time) {
    ghostCache.set(rowsOf(d), null);
    return null;
  }
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const evIds = ev ? (ev.data as Uint32Array) : null;
  const isDeath = ev ? ev.categories!.map((c) => DEATH_EVENT.test(c.trim())) : null;
  const { own, ids } = positionRows(d);
  const out = new Uint8Array(d.count);
  let any = false;
  const persons = spans.start.length - 1;
  let done = 0;
  for (let p = 0; p < persons; p++) {
    const s0 = spans.start[p];
    const s1 = spans.start[p + 1];
    if (s1 <= s0) continue;
    let k = s0;
    let counted = -1;
    for (let q = idx.start[p]; q < idx.start[p + 1]; q++) {
      // Rows a step, as in `deathsSteps`.
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[q];
      const t = time[r];
      while (k < s1 && t >= spans.to[k]) k++;
      if (k >= s1) break;
      if (t < spans.from[k]) continue;
      const e = evIds ? evIds[r] : -1;
      const death = !!(isDeath && e >= 0 && isDeath[e]);
      if (death) {
        // The span's first death row is the death; every other one inside it is the same death again.
        if (counted === k) {
          out[r] = 1;
          any = true;
        } else counted = k;
      } else if (t > spans.from[k] + SETTLE && (!own || !ids || own[ids[r]])) {
        out[r] = 1;
        any = true;
      }
    }
  }
  const res = any ? out : null;
  ghostCache.set(rowsOf(d), res);
  return res;
}
