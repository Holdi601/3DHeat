/**
 * What the heroes of a match do: each use of an ability with its moment, its start, its place and its target, from
 * the table's own rows. Every game's tables are read the same way; what a table does not say stays empty, so the
 * view shows a name without a place, or a place without an area, and never a guess.
 *
 * Rows read (column `event`):
 * - `ability`: the cast went off. `text` its id, `value` its level, `other` the unit hit - or, where the table sorts
 *   its rows by kind (`movement`, `item`, `weapon`, `ability`), the kind.
 * - `item`, where the table has `ability` rows too: an item went off, `text` its id (`item_...`).
 *   Where the table says where and at whom it was aimed (`toX/Y/Z`, `target`, `orderTime`), those are taken as they are.
 * - `cast_start`, `cast_stop`, `channel_end` (`doings.ts`): when the cast began and how long it was held.
 * - `order` with `other` = `cast_...`: the player's order. A `cast_position` row stands at the point it names. Its
 *   `value` is the ability's object number in that match, not its id: which ability that is, is learned from the
 *   casts that follow. The order is recorded; that it belongs to this cast is inferred, and `Use.start` says so.
 */

import { personRowsSteps } from '../data/flight';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import { matchIdsOf } from '../data/matchRows';
import type { Dataset } from '../state/types';
import { abilityColumnsHere, readNow } from './abilityColumns';
import { doingsSteps, firstFrom, type Begun } from './doings';
import { toWorld } from './objectives';
import { siegeUsesSteps } from './siegeUses';
import { cell, rowReader } from '../data/packed';

export type UseKind = 'ability' | 'movement' | 'item' | 'weapon' | 'other';
const KINDS: readonly UseKind[] = ['ability', 'movement', 'item', 'weapon', 'other'];

export interface Use {
  person: number;
  /** The row of the cast. */
  row: number;
  /** When it went off: recorded. */
  time: number;
  /** When the cast began, or (without `begun`) when it was ordered: a recorded moment, its pairing with this cast inferred. Null: neither found. */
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
  /** Its start is the recorded start of the cast itself, not an order. */
  begun?: boolean;
  /** When its channel ended, recorded. */
  until?: number;
  /** The way the hero looked when it went off, the view's coordinates, where the row says it. */
  dir?: [number, number, number];
  /** The converter worked out who or what it was: shown with a question mark. */
  unsure?: boolean;
}

/** Where it was aimed at or stands; null: the table names no place. */
export function placeOf(d: Dataset, u: Use): readonly [number, number, number] | null {
  return u.at ?? (u.placeRow >= 0 ? [d.px[u.placeRow], d.py[u.placeRow], d.pz[u.placeRow]] : null);
}

/** A cast is begun at most this long before it goes off, seconds; one held longer than this is no channel's end. */
const CAST_S = 6;
const HELD_S = 40;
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
  return readNow(abilityUsesSteps(d));
}

interface Order {
  time: number;
  row: number;
  number: number;
  point: boolean;
}

/** `abilityUses` in steps, for work spread over frames. */
export function* abilityUsesSteps(d: Dataset): SliceJob<Use[]> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  yield* abilityColumnsHere(d);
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
  const doings = yield* doingsSteps(d);
  const abilityId = event.categories.findIndex((c) => /^ability$/i.test(c.trim()));
  const orderId = event.categories.findIndex((c) => /^order$/i.test(c.trim()));
  if (abilityId < 0) return done();
  const itemId = event.categories.findIndex((c) => /^item$/i.test(c.trim()));
  const idx = yield* personRowsSteps(d);
  if (!idx) return done();

  const other = col('other');
  const value = col('value');
  const ev = rowReader(event);
  const tx = rowReader(text);
  const word = (r: number) => (other?.categories ? (other.categories[cell(other, r)] ?? '').trim() : '');
  const number = (r: number) => (value?.kind === 'number' ? cell(value, r) : NaN);
  const target = col('target');
  const orderTime = col('ordertime');
  const [toX, toY, toZ] = [col('tox'), col('toy'), col('toz')];
  const [dirX, dirY, dirZ] = [col('dirx'), col('diry'), col('dirz')];
  const three = (a: typeof event | undefined, b: typeof event | undefined, c: typeof event | undefined, r: number): [number, number, number] | null => {
    if (a?.kind !== 'number' || b?.kind !== 'number') return null;
    const v: [number, number, number] = [cell(a, r), cell(b, r), c?.kind === 'number' ? cell(c, r) : NaN];
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) return null;
    if (!Number.isFinite(v[2])) v[2] = NaN;
    return v;
  };
  let walked = 0;
  const matchAt = matchIdsOf(d).at;
  for (let p = 0; p + 1 < idx.start.length; p++) {
    // Each match on its own: loaded together they run on one clock, and an order's number is that match's.
    const played = new Map<number, { orders: Order[]; casts: Use[] }>();
    const here = (row: number) => {
      const m = matchAt(row);
      let l = played.get(m);
      if (!l) played.set(m, (l = { orders: [], casts: [] }));
      return l;
    };
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++walked % STEP_ROWS === 0) yield;
      const row = idx.rows[k];
      if (ev(row) === orderId) {
        const w = word(row);
        if (w.startsWith('cast_')) here(row).orders.push({ time: d.time[row], row, number: number(row), point: w === 'cast_position' });
      } else if (ev(row) === abilityId || (ev(row) === itemId && (text.categories[tx(row)] ?? '').startsWith('item_'))) {
        const w = word(row);
        const kind = ev(row) === itemId ? 'item' : KINDS.find((x) => x === w);
        const level = number(row);
        // A table that names kinds in `other` names whom it hit in `target`; without that column its `value` is a slot or a key, no level.
        const hit = target?.categories ? (target.categories[cell(target, row)] ?? '').trim() : '';
        const to = three(toX, toY, toZ, row);
        const dir = three(dirX, dirY, dirZ, row);
        const ordered = orderTime?.kind === 'number' ? cell(orderTime, row) : NaN;
        here(row).casts.push({
          person: p, row, time: d.time[row], start: ordered <= d.time[row] && d.time[row] - ordered <= CAST_S ? ordered : null, ability: text.categories[tx(row)] ?? '',
          kind: kind ?? 'ability', level: ev(row) !== itemId && (!kind || target) && level > 0 ? level : 0, target: hit || (kind ? '' : w), placeRow: -1,
          ...(to ? { at: onGround(toWorld(to, d.axes), d.py[row]) } : {}),
          ...(dir ? { dir: onGround(toWorld(dir, d.axes ? { ...d.axes, scale: 1 } : null), 0) } : facing(d, row)),
        });
      }
    }
    for (const [m, { casts, orders }] of played) {
      if (orders.length) pair(casts, orders);
      begin(casts, (doings.begun.get(p) ?? []).filter((b) => b.match === m), (doings.channelEnds.get(p) ?? []).filter((e) => e.match === m));
      for (const c of casts) out.push(c);
    }
  }
  out.sort((a, b) => a.time - b.time);
  return done();
}

/** The way the hero looked then: a table's look columns are the row's heading once loaded, no columns of their own any more. */
function facing(d: Dataset, row: number): { dir?: [number, number, number] } {
  const yaw = d.yaw?.[row] ?? 0;
  // Exactly nought both ways is a row that names none.
  if (!Number.isFinite(yaw) || (yaw === 0 && !d.pitch?.[row])) return {};
  return { dir: [Math.sin(yaw), 0, -Math.cos(yaw)] };
}

/** A point whose height the table leaves out lies at `height`. */
function onGround(w: [number, number, number], height: number): [number, number, number] {
  return w.map((x, i) => (Number.isFinite(x) ? x : i === 1 ? height : 0)) as [number, number, number];
}

/** Gives each cast its own recorded beginning and, where it was held, its end. */
function begin(casts: Use[], begun: readonly Begun[], ends: readonly { time: number; ability: string }[]): void {
  const taken = new Set<Begun>();
  for (const c of casts) {
    for (let i = firstFrom(begun, c.time + SLACK_S, (b) => b.time) - 1; i >= 0 && c.time - begun[i].time <= CAST_S; i--) {
      const b = begun[i];
      if (b.ability !== c.ability || b.stopped !== undefined || taken.has(b)) continue;
      taken.add(b);
      c.start = Math.min(b.time, c.time);
      c.begun = true;
      break;
    }
  }
  // A channel's end belongs to the last cast of that ability before it.
  for (const e of ends) {
    for (let i = firstFrom(casts, e.time + SLACK_S, (c) => c.time) - 1; i >= 0 && e.time - casts[i].time <= HELD_S; i--) {
      if (casts[i].ability !== e.ability) continue;
      if (e.time > casts[i].time) casts[i].until ??= e.time;
      break;
    }
  }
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
    // The table says it already.
    if (c.start !== null) continue;
    for (let i = upTo(c.time + SLACK_S) - 1; i >= 0 && c.time - orders[i].time <= ORDER_S; i--) {
      if (named.get(orders[i].number) !== c.ability) continue;
      c.start = Math.min(orders[i].time, c.time);
      if (orders[i].point && !c.at) c.placeRow = orders[i].row;
      break;
    }
  }
}
