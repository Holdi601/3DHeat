/**
 * What a table records of the heroes' doing beside the moment an ability went off (`abilityUses.ts`), read in one
 * pass a slice a frame. Every part is empty where the table has no such rows; nothing here is worked out.
 *
 * Rows read (column `event`; `text` the ability):
 * - `cast_start` / `cast_stop`: the cast began; it ended without going off. `value` of the start: seconds until it
 *   goes off, where the game says them.
 * - `channel_end`: a channel ended.
 * - `attack` / `attack_stop`: a swing or shot began (`value`: seconds until it lands); it was broken off before.
 * - `status` / `status_end`: a state of the hero, `text` its word. `transform` / `transform_end`: another form.
 * - `ability_object` / `ability_object_end`: something an ability put into the world, `value` its number, the row at
 *   its place: one row where it began and more while it moves. `other` = `effect`: a sign of the game's at a place.
 * - `damage`: who an ability hit (`text` the ability, `other` or `target` whom).
 */

import { cell, rowReader } from '../data/packed';
import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import { matchIdsOf } from '../data/matchRows';
import { abilityColumnsHere } from './abilityColumns';
import type { Dataset } from '../state/types';

/** A cast on its way: begun at `from`, off (or due) at `at`. */
export interface Begun {
  time: number;
  row: number;
  ability: string;
  /** Seconds until it goes off as the game has it; NaN: not said. */
  point: number;
  /** When it was broken off. */
  stopped?: number;
  /** Which match it is of (`data/matchRows.ts`): loaded together they run on one clock. */
  match: number;
}

export interface Swing {
  match: number;
  time: number;
  /** When it lands or leaves; its start where the table does not say. */
  lands: number;
  stopped?: number;
}

/** Something of an ability's in the world: where it was at which moments, in the view's coordinates. */
export interface AbilityObject {
  person: number;
  /** The row it began with. */
  row: number;
  ability: string;
  effect: boolean;
  from: number;
  /** Its recorded end; NaN: the table has none. */
  to: number;
  /** time, x, y, z of each row, in order. */
  path: number[];
}

export interface Doings {
  begun: Map<number, Begun[]>;
  channelEnds: Map<number, { time: number; ability: string; match: number }[]>;
  swings: Map<number, Swing[]>;
  /** In the order they began. */
  objects: AbilityObject[];
  /** The longest an object with an end stays, seconds: how far back to look. */
  longest: number;
  /** Person -> what their abilities hit, in time order. */
  hits: Map<number, { time: number; ability: string; target: string; match: number }[]>;
  /** Whether swings are recorded at all: then a hit is no second sign of one. */
  hasSwings: boolean;
}

const STEP_ROWS = 1 << 15;
/** An object with no recorded end is drawn no longer than this after its last row, seconds. */
export const NO_END_S = 0.5;

const cache = new WeakMap<object, Doings>();
const jobs = new WeakMap<object, SliceJob<Doings>>();

/** Once worked out; null meanwhile. */
export function doingsSoon(d: Dataset): Doings | null {
  return sliced(cache, jobs, rowsOf(d), () => doingsSteps(d)) ?? null;
}

const WORDS = ['cast_start', 'cast_stop', 'channel_end', 'attack', 'attack_stop', 'ability_object', 'ability_object_end', 'damage'] as const;

export function* doingsSteps(d: Dataset): SliceJob<Doings> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  yield* abilityColumnsHere(d);
  const out: Doings = { begun: new Map(), channelEnds: new Map(), swings: new Map(), objects: [], longest: 0, hits: new Map(), hasSwings: false };
  const done = () => {
    cache.set(rowsOf(d), out);
    return out;
  };
  const col = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name);
  const event = col('event');
  const text = col('text');
  if (!event?.categories || !text?.categories || !d.time || !d.personId) return done();
  const does = event.categories.map((c) => WORDS.find((w) => w === c.trim().toLowerCase()));
  // Hits alone say nothing of abilities: a table of shots is full of them.
  if (!does.some((w) => w && w !== 'damage' && w !== 'attack') && !event.categories.some((c) => /^ability$/i.test(c.trim()))) return done();
  if (!does.some(Boolean)) return done();
  const idx = yield* personRowsSteps(d);
  if (!idx) return done();
  const value = col('value');
  const other = col('other');
  const target = col('target');
  const ev = rowReader(event);
  const tx = rowReader(text);
  const word = (a: typeof event | undefined, r: number) => (a?.categories?.[cell(a, r)] ?? '').trim();
  const number = (r: number) => (value?.kind === 'number' ? cell(value, r) : NaN);
  const matchAt = matchIdsOf(d).at;
  let walked = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    const begun: Begun[] = [];
    const ends: { time: number; ability: string; match: number }[] = [];
    const swings: Swing[] = [];
    const hits: { time: number; ability: string; target: string; match: number }[] = [];
    const open = new Map<string, AbilityObject>();
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const r = idx.rows[k];
      const what = does[ev(r)];
      if (!what) continue;
      const time = d.time[r];
      const match = matchAt(r);
      const ability = (text.categories[tx(r)] ?? '').trim();
      switch (what) {
        case 'cast_start':
          begun.push({ time, row: r, ability, point: number(r), match });
          break;
        case 'cast_stop':
          for (let i = begun.length - 1; i >= 0; i--) if (begun[i].ability === ability && begun[i].match === match) {
            begun[i].stopped ??= time;
            break;
          }
          break;
        case 'channel_end':
          ends.push({ time, ability, match });
          break;
        case 'attack':
          swings.push({ time, lands: time + (number(r) > 0 ? number(r) : 0), match });
          break;
        case 'attack_stop':
          for (let i = swings.length - 1; i >= 0; i--) if (swings[i].match === match) {
            swings[i].stopped ??= time;
            break;
          }
          break;
        case 'damage':
          if (ability) hits.push({ time, ability, target: word(target, r) || word(other, r), match });
          break;
        default: {
          const key = `${match}|${ability}|${number(r)}`;
          let o = open.get(key);
          if (!o) {
            if (what === 'ability_object_end') break;
            o = { person: p, row: r, ability, effect: word(other, r) === 'effect', from: time, to: NaN, path: [] };
            open.set(key, o);
            out.objects.push(o);
          }
          o.path.push(time, d.px[r], d.py[r], d.pz[r]);
          if (what === 'ability_object_end') {
            o.to = time;
            open.delete(key);
          }
        }
      }
    }
    if (begun.length) out.begun.set(p, begun);
    if (ends.length) out.channelEnds.set(p, ends);
    if (swings.length) out.swings.set(p, swings);
    if (hits.length) out.hits.set(p, hits);
  }
  out.objects.sort((a, b) => a.from - b.from);
  for (const o of out.objects) out.longest = Math.max(out.longest, endOf(o) - o.from);
  out.hasSwings = out.swings.size > 0;
  return done();
}

/** When an object is gone: its recorded end, else a moment after its last row. */
export function endOf(o: AbilityObject): number {
  return Number.isFinite(o.to) ? o.to : o.path[o.path.length - 4] + NO_END_S;
}

/** Where an object is at `t`: on a straight line between its rows, resting at the last. */
export function objectAt(o: AbilityObject, t: number): [number, number, number] {
  const p = o.path;
  let i = 0;
  while (i + 4 < p.length && p[i + 4] <= t) i += 4;
  if (i + 4 >= p.length || t <= p[i]) return [p[i + 1], p[i + 2], p[i + 3]];
  const f = (t - p[i]) / (p[i + 4] - p[i]);
  return [p[i + 1] + (p[i + 5] - p[i + 1]) * f, p[i + 2] + (p[i + 6] - p[i + 2]) * f, p[i + 3] + (p[i + 7] - p[i + 3]) * f];
}

/** Index of the first of `list` (in time order) at or after `t`. */
export function firstFrom<T>(list: readonly T[], t: number, time: (x: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (time(list[m]) < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** The objects in the world at `t`. */
export function objectsAt(g: Doings, t: number): AbilityObject[] {
  const out: AbilityObject[] = [];
  for (let i = firstFrom(g.objects, t - g.longest, (o) => o.from); i < g.objects.length && g.objects[i].from <= t; i++) if (t < endOf(g.objects[i])) out.push(g.objects[i]);
  return out;
}
