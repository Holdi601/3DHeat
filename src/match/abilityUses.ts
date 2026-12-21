/**
 * What the heroes of a match do: each use of an ability with its moment, its start, its place and its target, from
 * the table's own rows. Every game's tables are read the same way; what a table does not say stays empty, so the
 * view shows a name without a place, or a place without an area, and never a guess.
 *
 * Rows read (column `event`):
 * - `ability`: the cast went off. `text` its id, `value` its level, `other` the unit hit - or, where the table sorts
 *   its rows by kind (`movement`, `item`, `weapon`, `ability`), the kind.
 * - `order` with `other` = `cast_...`: the player's order. A `cast_position` row stands at the point it names. Its
 *   `value` is the ability's object number in that match, not its id: which ability that is, is learned from the
 *   casts that follow. The order is recorded; that it belongs to this cast is inferred, and `Use.start` says so.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { siegeUsesSteps } from './siegeUses';

export type UseKind = 'ability' | 'movement' | 'item' | 'weapon' | 'other';
const KINDS: readonly UseKind[] = ['ability', 'movement', 'item', 'weapon', 'other'];

export interface Use {
  person: number;
  /** The row of the cast. */
  row: number;
  /** When it went off: recorded. */
  time: number;
  /** When it was ordered: a recorded moment, its pairing with this cast inferred. Null: no order found. */
  start: number | null;
  ability: string;
  kind: UseKind;
  /** 0: not said. */
  level: number;
  /** The unit hit, as the table names it; '' where it says none. */
  target: string;
  /** The row that stands at the point on the ground it was aimed at; -1: the table names none. */
  placeRow: number;
  /** Its place where a row's own columns name it (`siegeUses.ts`), in the view's coordinates; absent: `placeRow` says. */
  at?: [number, number, number];
  /** The converter worked out who or what it was: shown with a question mark. */
  unsure?: boolean;
}

/** Where it was aimed at or stands; null: the table names no place. */
export function placeOf(d: Dataset, u: Use): readonly [number, number, number] | null {
  return u.at ?? (u.placeRow >= 0 ? [d.px[u.placeRow], d.py[u.placeRow], d.pz[u.placeRow]] : null);
}

/** An order this long before a cast can still be its own (walking into range comes first), seconds. */
const ORDER_S = 3;
/** Orders this close before a cast teach which ability a number is, seconds. */
const LEARN_S = 0.5;
/** Rows of one server step may be a little out of order. */
const SLACK_S = 0.05;
/** A number is taken for an ability from so many votes and this share of them on. */
const VOTES = 2;
const SHARE = 0.8;
const STEP_ROWS = 1 << 15;

const cache = new WeakMap<object, Use[]>();
const jobs = new WeakMap<object, SliceJob<Use[]>>();

/** The uses in time order once worked out, null while they are worked out a slice a frame. */
export function abilityUsesSoon(d: Dataset): Use[] | null {
  return sliced(cache, jobs, rowsOf(d), () => abilityUsesSteps(d)) ?? null;
}

/** `abilityUsesSoon` worked out at once (tests, tools). */
export function abilityUses(d: Dataset): Use[] {
  const g = abilityUsesSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

interface Order {
  time: number;
  row: number;
  number: number;
  point: boolean;
}

/** `abilityUses` in steps, for work spread over frames. */
export function* abilityUsesSteps(d: Dataset): Generator<void, Use[], void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const out: Use[] = [];
  const done = () => {
    cache.set(rowsOf(d), out);
    return out;
  };
  const col = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name);
  const event = col('event');
  const text = col('text');
  for (const u of yield* siegeUsesSteps(d)) out.push(u);
  if (out.length) return done();
  if (!event?.categories || !text?.categories || !d.time || !d.personId) return done();
  const abilityId = event.categories.findIndex((c) => /^ability$/i.test(c.trim()));
  const orderId = event.categories.findIndex((c) => /^order$/i.test(c.trim()));
  if (abilityId < 0) return done();
  const idx = yield* personRowsSteps(d);
  if (!idx) return done();

  const other = col('other');
  const value = col('value');
  const ev = event.data as Uint32Array;
  const tx = text.data as Uint32Array;
  const word = (r: number) => (other?.categories ? (other.categories[(other.data as Uint32Array)[r]] ?? '').trim() : '');
  const number = (r: number) => (value?.kind === 'number' ? (value.data as Float32Array)[r] : NaN);
  let walked = 0;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    const orders: Order[] = [];
    const casts: Use[] = [];
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = idx.rows[k];
      if (ev[row] === orderId) {
        const w = word(row);
        if (w.startsWith('cast_')) orders.push({ time: d.time[row], row, number: number(row), point: w === 'cast_position' });
      } else if (ev[row] === abilityId) {
        const w = word(row);
        const kind = KINDS.find((x) => x === w);
        const level = number(row);
        casts.push({
          person: p, row, time: d.time[row], start: null, ability: text.categories[tx[row]] ?? '',
          kind: kind ?? 'ability', level: !kind && level > 0 ? level : 0, target: kind ? '' : w, placeRow: -1,
        });
      }
    }
    if (orders.length) pair(casts, orders);
    for (const c of casts) out.push(c);
  }
  out.sort((a, b) => a.time - b.time);
  return done();
}

/** Gives each cast of one player the order it came from. */
function pair(casts: Use[], orders: Order[]): void {
  /** The orders' index after the last one at or before `t`. */
  const upTo = (t: number) => {
    let lo = 0;
    let hi = orders.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (orders[m].time <= t) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const votes = new Map<number, Map<string, number>>();
  for (const c of casts) {
    const o = orders[upTo(c.time + SLACK_S) - 1];
    if (!o || c.time - o.time > LEARN_S || !Number.isFinite(o.number)) continue;
    let v = votes.get(o.number);
    if (!v) votes.set(o.number, (v = new Map()));
    v.set(c.ability, (v.get(c.ability) ?? 0) + 1);
  }
  const named = new Map<number, string>();
  for (const [n, v] of votes) {
    let all = 0;
    let best = '';
    let most = 0;
    for (const [a, k] of v) {
      all += k;
      if (k > most) [best, most] = [a, k];
    }
    if (most >= VOTES && most / all >= SHARE) named.set(n, best);
  }
  for (const c of casts) {
    for (let i = upTo(c.time + SLACK_S) - 1; i >= 0 && c.time - orders[i].time <= ORDER_S; i--) {
      if (named.get(orders[i].number) !== c.ability) continue;
      c.start = Math.min(orders[i].time, c.time);
      if (orders[i].point) c.placeRow = orders[i].row;
      break;
    }
  }
}
