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
import { positionRows } from './positionRows';
import { ANY_MATCH, matchIdsOf } from './matchRows';
import { rowsOf } from '../state/lineage';
import { sliced, type SliceJob } from './slices';
import { rowReader } from './packed';

export const DEATH_EVENT = /^(death|dead|died|killed|destroyed|player_death|hasbeendestroyed)$/i;
export const REVIVE_EVENT = /^(spawn(ed)?|respawn(ed)?|revived?|resurrect(ed)?)$/i;
const ALIVE_COLUMN = /^(alive|is_?alive)$/i;
const ROUND_COLUMN = /^round$/i;
const HEALTH_COLUMN = /^(health|hp|hit_?points)$/i;
/** Seconds after a death in which an alive row does not count: a sample taken the same moment as the death. */
export const SETTLE = 0.1;
/** Seconds after a death from which another death of the same one is a new one, in data that never says who is back (a table of kills and deaths alone). */
const AGAIN = 10;

export interface Deaths {
  /** Per person, where its dead spans start in `from` and `to`; `start[p + 1]` where they end. */
  start: Int32Array;
  /** When each span starts: the death. */
  from: Float64Array;
  /** When it ends: alive again; Infinity for dead to the end. */
  to: Float64Array;
  /** Whether anyone dies. */
  any: boolean;
  /** Which match each span is of (`matchRows.ts`), a person's by match and in time order within one; absent where the data is one match. */
  match?: Int32Array;
}

const cache = new WeakMap<Dataset, Deaths>();

/** A category label as a number: yes or no, a number written out, NaN for neither. */
export function labelValue(label: string | undefined): number {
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
    const ids = rowReader(a);
    return (r) => values[ids(r)] ?? NaN;
  }
  return rowReader(a);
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
  const people = d.personId && d.time ? yield* personRowsSteps(d) : null;
  const idx = people && (yield* byMatchSteps(d, people));
  const out = yield* spansSteps(d, idx);
  if (idx?.of) byPerson(out, idx.of);
  // Another asker may have worked it out meanwhile.
  const had = cache.get(rowsOf(d));
  if (had) return had;
  cache.set(rowsOf(d), out);
  return out;
}

/** Each person's rows, one list a person, or one a person in each match. */
interface Lists {
  start: Uint32Array;
  rows: Uint32Array;
  /** Where a person has a list a match: whose list `l` is (`person[l]`), of which match, and how many persons there are. */
  of?: { person: number[]; match: number[]; persons: number };
}

/** Spans found a list each, as spans a person that say their match. */
function byPerson(e: Deaths, of: NonNullable<Lists['of']>): void {
  const start = new Int32Array(of.persons + 1);
  const match = new Int32Array(e.from.length);
  for (let l = 0; l < of.person.length; l++) {
    start[of.person[l] + 1] += e.start[l + 1] - e.start[l];
    match.fill(of.match[l], e.start[l], e.start[l + 1]);
  }
  for (let p = 0; p < of.persons; p++) start[p + 1] += start[p];
  e.start = start;
  e.match = match;
}

/** The columns that say who is dead, and which labels of the event column are a death and a return. */
export function deathSigns(d: Dataset) {
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  return {
    alive: d.attrs.find((a) => ALIVE_COLUMN.test(a.name.trim())) ?? null,
    health: d.attrs.find((a) => a.kind === 'number' && HEALTH_COLUMN.test(a.name.trim())) ?? null,
    round: d.attrs.find((a) => ROUND_COLUMN.test(a.name.trim())) ?? null,
    ev,
    death: ev ? ev.categories!.map((c) => DEATH_EVENT.test(c.trim())) : null,
    revive: ev ? ev.categories!.map((c) => REVIVE_EVENT.test(c.trim())) : null,
  };
}

/** The dead spans of each list of rows (a person's, or one's in one match), in time order. */
function* spansSteps(d: Dataset, idx: Lists | null): Generator<void, Deaths, void> {
  const persons = idx ? idx.start.length - 1 : Math.max(1, d.personLabels.length);
  const none: Deaths = { start: new Int32Array(persons + 1), from: new Float64Array(0), to: new Float64Array(0), any: false };
  const { alive, health, round, ev, death, revive } = deathSigns(d);
  const time = d.time;
  if (!idx || !time || (!alive && !health && !(death && death.some(Boolean)))) return none;
  const { own, ids } = positionRows(d);
  const evIds = ev ? rowReader(ev) : null;
  const aliveAt = alive ? reader(alive) : null;
  const healthAt = health ? rowReader(health) : null;
  // The round a row is of, a number or its label's place in the list; NaN for none.
  const roundIds = round ? rowReader(round) : null;
  const roundAt = roundIds ? (r: number) => (round!.kind === 'category' && !(round!.categories?.[roundIds(r)] ?? '').trim() ? NaN : roundIds(r)) : null;
  // Nothing in the data says who is back: only the next death does.
  const unsaid = !alive && !health && !round && !(revive && revive.some(Boolean));
  const P: number[] = [];
  const F: number[] = [];
  const T: number[] = [];
  let done = 0;
  for (let p = 0; p < persons; p++) {
    let since = NaN;
    let diedIn = NaN;
    /** Where nothing says who is back: their first place after the death, which counts once they die again. */
    let seen = NaN;
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      // A step is rows, not people: one person of a hundred matches (a player's name across them) is
      // millions of rows, and a step of them all took 39 ms of a frame (FB12-D1, 165 CS2 matches).
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[k];
      const t = time[r];
      const e = evIds ? evIds(r) : -1;
      let state = aliveAt ? aliveAt(r) : NaN;
      // -1 is "this row does not say" (Arma Reforger's hits and repairs): each was a death that lasted a blink.
      if (state < 0) state = NaN;
      if (Number.isNaN(state) && health && (!own || !ids || own[ids(r)])) state = healthAt!(r);
      if (Number.isNaN(since)) {
        if ((death && e >= 0 && death[e]) || state <= 0) {
          since = t;
          diedIn = roundAt ? roundAt(r) : NaN;
          seen = NaN;
        }
      } else if (unsaid) {
        if (death![e]) {
          if (t - since > AGAIN) {
            P.push(p);
            F.push(since);
            T.push(Number.isNaN(seen) ? t : seen);
            since = t;
            seen = NaN;
          }
        } else if (Number.isNaN(seen) && t > since + SETTLE && (!own || !ids || own[ids(r)])) seen = t;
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
  if (!P.length) return none;
  // The spans are in person order already.
  const start = new Int32Array(persons + 1);
  for (const p of P) start[p + 1]++;
  for (let p = 0; p < persons; p++) start[p + 1] += start[p];
  return { start, from: Float64Array.from(F), to: Float64Array.from(T), any: true };
}

/**
 * The people's rows taken apart by match, where several are loaded: they all
 * run on one clock, so a player of two of them died in the one and "again" a
 * moment later in the other - of 22 CS2 matches 3% of the deaths were lost.
 * The lists themselves where there is one match.
 */
function* byMatchSteps(d: Dataset, idx: Lists): Generator<void, Lists, void> {
  const { at: ids, count: n } = matchIdsOf(d);
  if (!n) return idx;
  const start = [0];
  const of = { person: [] as number[], match: [] as number[], persons: idx.start.length - 1 };
  const rows = new Uint32Array(idx.rows.length);
  const count = new Uint32Array(n);
  let done = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    const [from, to] = [idx.start[p], idx.start[p + 1]];
    const met: number[] = [];
    for (let k = from; k < to; k++) {
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const m = ids(idx.rows[k]);
      if (!count[m]++) met.push(m);
    }
    // Where each match's rows start, then the rows into their places: their order in time stays.
    let at = from;
    for (const m of met) {
      const c = count[m];
      count[m] = at;
      at += c;
      start.push(at);
      of.person.push(p);
      of.match.push(m);
    }
    for (let k = from; k < to; k++) {
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      rows[count[ids(idx.rows[k])]++] = idx.rows[k];
    }
    for (const m of met) count[m] = 0;
  }
  return { start: Uint32Array.from(start), rows, of };
}

/** When person `p` died, if dead at `t` in `match` (the start of the dead span `t` is in); NaN alive. Of several matches loaded the one drawn is to be said: they run on one clock. */
export function deadSince(e: Deaths, p: number, t: number, match = ANY_MATCH): number {
  if (!e.any) return NaN;
  for (let k = e.start[p]; k < e.start[p + 1]; k++) if (t >= e.from[k] && t < e.to[k] && inMatch(e, k, match)) return e.from[k];
  return NaN;
}

/** Whether person `p` is dead at `t` in `match`. */
export function deadAt(e: Deaths, p: number, t: number, match = ANY_MATCH): boolean {
  return !Number.isNaN(deadSince(e, p, t, match));
}

/** Whether span `k` is of `match` (any: `ANY_MATCH`). */
export function inMatch(e: Deaths, k: number, match: number): boolean {
  return match === ANY_MATCH || !e.match || e.match[k] === match;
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
  let last = b - 1;
  // Of several matches the spans are by match: the latest of them all.
  if (e.match) for (let k = e.start[p]; k < b; k++) if (e.from[k] > e.from[last]) last = k;
  return b > e.start[p] ? [e.from[last], e.to[last]] : null;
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
  const people = (yield* deathsSteps(d)).any ? yield* personRowsSteps(d) : null;
  const idx = people && (yield* byMatchSteps(d, people));
  const spans = !idx || idx === people ? yield* deathsSteps(d) : yield* spansSteps(d, idx);
  const time = d.time;
  if (!spans.any || !idx || !time) {
    ghostCache.set(rowsOf(d), null);
    return null;
  }
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const evIds = ev ? rowReader(ev) : null;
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
      const e = evIds ? evIds(r) : -1;
      const death = !!(isDeath && e >= 0 && isDeath[e]);
      if (death) {
        // The span's first death row is the death; every other one inside it is the same death again.
        if (counted === k) {
          out[r] = 1;
          any = true;
        } else counted = k;
      } else if (t > spans.from[k] + SETTLE && (!own || !ids || own[ids(r)])) {
        out[r] = 1;
        any = true;
      }
    }
  }
  const res = any ? out : null;
  ghostCache.set(rowsOf(d), res);
  return res;
}
