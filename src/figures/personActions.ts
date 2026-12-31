/**
 * What a person is doing at a moment, for their figure's animation (`personRig.ts`): firing, reloading, planting
 * or defusing (using something on the ground), from a table's own event rows at that person, and how far into it.
 *
 * Event names (any table's `event` column): a shot (`fire`, `shot`, `weapon_fire`, `shoot`), a reload (`reload`,
 * `weapon_reload`), a plant or defuse begun (`plant`, `plant_begin`, `bomb_beginplant`, `defuse`, `defuse_begin`,
 * `bomb_begindefuse`, Siege's `defuser_plant` ...), a throw (`throw`, else `grenade_thrown`: the moment it leaves the
 * hand) or a slash (`slash`, `stab`), and in Siege a panel or a gadget put up (`match/siegeUses.ts`):
 * a panel from when its row says the work began - not shown where it does not say. A row `plant` or `defuse` says it is
 * done: the kneeling ends there, and begins with the row that says so (`plant_start`) or, where there is none
 * (Counter-Strike, VALORANT), when the player came to stand still. Worked out once a dataset, a slice a frame (`data/slices.ts`).
 */

import type { Dataset } from '../state/types';
import { personRowsSteps } from '../data/flight';
import { rowsOf } from '../state/lineage';
import { sliced, type SliceJob } from '../data/slices';
import { ACTION, EMPTY_HANDS, firePart, SWING_LETS_GO, swingPart, WEAPON, WEAPON_WAYS, weaponWay } from './personRig';
import { AIMING_COLUMNS, BEHAVIOUR_COLUMNS, CLIMB_COLUMNS, WEAPON_STATE_COLUMNS } from '../data/postureColumns';
import { unitsPerMetreOf } from '../data/worldUnits';
import { siegeUsesSteps } from '../match/siegeUses';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';
import { cell, keptReader, type RowRead, rowReader, rowsIn } from '../data/packed';

const FIRE = /^(fire|fired|shot|shots|shoot|weapon_?fire|attack|gunshot)$/i;
const RELOAD = /^(weapon_?)?reload(ed|ing)?$/i;
const USE = /^(bomb_?)?(begin_?)?(plant|defuse)(_?(begin|start(ed)?))?$|^defuser_?(plant|pickup|disable)|^(plant|defuse)_?attempt/i;

/** The bomb is planted or defused with this row; the word says which (the third part). */
const USE_DONE = /^((bomb|spike|defuser)_?)?(plant(ed)?|defused?)$/i;
/** It was left off with this row. */
const USE_LEFT = /^((bomb|spike|defuser)_?)?(abort_?)?(plant|defuse)(_?(interrupted|abort(ed)?|stopped|failed|cancelled))?$/i;
/** Seconds a plant and a defuse take at most in any of the games: longer still before one is waiting, not work. */
const PLANT_MOST_S = 4;
const DEFUSE_MOST_S = 10.2;
/** Metres a player who plants or defuses is moved by at most. */
const STILL_M = 0.4;

const THROW = /^(throw|throws|threw)$/i;
const THROWN = /^(grenade_?thrown|thrown?_?grenade)$/i;
const SLASH = /^(slash|stab|knife_?(slash|stab|attack))$/i;

/** Actions of the one hand that holds a knife or a grenade, beside the pose word's own (`ACTION`): drawn as a swing (`personRig.ts` `swingPart`). */
export const THROWS = 8;
export const SLASHES = 9;
/** Seconds a throw takes, and how long before its row it begins: the row is when it leaves the hand. */
export const THROW_S = 0.7;
const THROW_LEAD = THROW_S * SWING_LETS_GO;
/** Seconds a slash takes: the row is its beginning, the arm half way up. */
export const SLASH_S = 0.45;
const SLASH_FROM = 0.2;

/** Seconds a shot's recoil, a reload and a plant or defuse are shown. */
export const FIRE_S = 0.25;
export const RELOAD_S = 2.2;
export const USE_S = 4;
/** A gadget set down: the table has the moment alone, shown this long about it. */
const DEPLOY_S = 1.2;

export interface PersonActions {
  /** Per person, where its events start in `time` and `code`; `start[p + 1]` where they end. */
  start: Int32Array;
  time: Float64Array;
  code: Uint8Array;
  /** Seconds it lasts; NaN: as long as its code usually does. */
  span: Float32Array;
  any: boolean;
  /** Of which match each is, where several are loaded (`data/matchRows.ts`): they run on one clock. */
  match?: Int32Array;
}

const cache = new WeakMap<object, PersonActions>();
const jobs = new WeakMap<object, SliceJob<PersonActions>>();
const STEP_ROWS = 1 << 15;

/** The actions once worked out, null while they are worked out a slice a frame. */
export function actionsSoon(d: Dataset): PersonActions | null {
  return sliced(cache, jobs, rowsOf(d), () => actionsSteps(d)) ?? null;
}

/** `actionsSoon` worked out at once (tests, tools). */
export function actionsOf(d: Dataset): PersonActions {
  const g = actionsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

function* actionsSteps(d: Dataset): SliceJob<PersonActions> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const persons = Math.max(1, d.personLabels.length);
  const none: PersonActions = { start: new Int32Array(persons + 1), time: new Float64Array(0), code: new Uint8Array(0), span: new Float32Array(0), any: false };
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  // A table that names the throw and what the game said of it has one throw twice.
  const thrown = ev?.categories!.some((c) => THROW.test(c.trim())) ? THROW : THROWN;
  const codes = ev ? ev.categories!.map((c) => (USE_DONE.test(c.trim()) ? ACTION.use : FIRE.test(c.trim()) ? ACTION.fire : RELOAD.test(c.trim()) ? ACTION.reload : USE.test(c.trim()) ? ACTION.use : thrown.test(c.trim()) ? THROWS : SLASH.test(c.trim()) ? SLASHES : 0)) : null;
  // What a plant's or defuse's row says: 1 begun, 2 done, 3 left off.
  const uses = ev ? ev.categories!.map((x) => { const w = x.trim(); return USE_DONE.test(w) ? 2 : USE.test(w) ? 1 : USE_LEFT.test(w) ? 3 : 0; }) : [];
  const siege = yield* siegeUsesSteps(d);
  if (!ev || !codes || (!codes.some(Boolean) && !siege.length) || !d.personId || !d.time) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const idx = yield* personRowsSteps(d);
  if (!idx) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const ids = rowReader(ev);
  const time = d.time;
  const start = new Int32Array(persons + 1);
  const T: number[] = [];
  const C: number[] = [];
  const S: number[] = [];
  const M: number[] = [];
  const matches = matchIdsOf(d);
  /** Per person: what it puts up. */
  const puts = new Map<number, [number, number, number][]>();
  for (const u of siege) {
    const deploy = ev.categories![cell(ev, u.row)].trim() === 'gadget_deploy';
    if (!deploy && u.start === null) continue;
    const from = deploy ? u.time - DEPLOY_S / 2 : u.start!;
    puts.set(u.person, [...(puts.get(u.person) ?? []), [from, deploy ? DEPLOY_S : u.time - from, matches.at(u.row)]]);
  }
  const still = uses.some((u) => u === 2) ? STILL_M * unitsPerMetreOf(d) : 0;
  let done = 0;
  for (let p = 0; p < persons; p++) {
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[k];
      const c = codes[ids(r)] ?? 0;
      const use = uses[ids(r)] ?? 0;
      if (!c && !use) continue;
      const m = matches.at(r);
      let span = NaN;
      // A throw begins before its row: put in where it belongs.
      let at = c === THROWS ? time[r] - THROW_LEAD : time[r];
      if (use > 1) {
        // The end of one: of the begun one before it, else of standing still.
        const most = /defuse/i.test(ev.categories![ids(r)]) ? DEFUSE_MOST_S : PLANT_MOST_S;
        let j = T.length - 1;
        while (j >= start[p] && (C[j] !== ACTION.use || M[j] !== m)) j--;
        if (j >= start[p] && Number.isNaN(S[j]) && time[r] >= T[j] && time[r] - T[j] <= DEFUSE_MOST_S) {
          S[j] = Math.max(0.05, time[r] - T[j]);
          continue;
        }
        if (use === 3) continue;
        at = stoodFrom(d, idx.rows, idx.start[p], k, still, most);
        span = time[r] - at;
        if (!(span > 0.2)) continue;
      }
      let i = T.length;
      while (i > start[p] && T[i - 1] > at) i--;
      if (i === T.length) T.push(at), C.push(c), S.push(span), M.push(m);
      else T.splice(i, 0, at), C.splice(i, 0, c), S.splice(i, 0, span), M.splice(i, 0, m);
    }
    const own = puts.get(p);
    if (own) {
      const all = [...T.splice(start[p]).map((t, i) => [t, C[start[p] + i], S[start[p] + i], M[start[p] + i]]), ...own.map(([t, s, m]) => [t, ACTION.use, s, m])].sort((a, b) => a[0] - b[0]);
      C.length = S.length = M.length = start[p];
      for (const [t, c, s, m] of all) {
        T.push(t);
        C.push(c);
        S.push(s);
        M.push(m);
      }
    }
    start[p + 1] = T.length;
  }
  const out: PersonActions = { start, time: Float64Array.from(T), code: Uint8Array.from(C), span: Float32Array.from(S), any: T.length > 0, ...(matches.count ? { match: Int32Array.from(M) } : {}) };
  cache.set(rowsOf(d), out);
  return out;
}

/** Since when the person of row `rows[k]` has stood where that row is, `most` seconds back at most: `from` their first row. */
function stoodFrom(d: Dataset, rows: ArrayLike<number>, from: number, k: number, still: number, most: number): number {
  const r = rows[k];
  const end = d.time![r];
  let at = end;
  for (let i = k - 1; i >= from; i--) {
    const q = rows[i];
    if (end - d.time![q] > most) return end - most;
    if (Math.hypot(d.px[q] - d.px[r], d.py[q] - d.py[r], d.pz[q] - d.pz[r]) > still) break;
    at = d.time![q];
  }
  return at;
}

/** Person `p`'s last event in `match` at or before `t`, -1 none. */
function lastAt(a: PersonActions | null, p: number, t: number, match: number): number {
  if (!a || !a.any || p < 0 || p + 1 >= a.start.length) return -1;
  let lo = a.start[p];
  let hi = a.start[p + 1] - 1;
  if (hi < lo || a.time[lo] > t) return -1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (a.time[m] <= t) lo = m;
    else hi = m - 1;
  }
  if (a.match && match !== ANY_MATCH) while (a.match[lo] !== match) if (--lo < a.start[p]) return -1;
  return lo;
}

/** Seconds after a throw in which rows may still name what was thrown. */
const GONE_S = 1;
/** Whether what person `p` threw has left the hand at `t`, and no later row is due to say so yet. */
export function letGo(a: PersonActions | null, p: number, t: number, match = ANY_MATCH): boolean {
  const k = lastAt(a, p, t, match);
  if (k < 0 || a!.code[k] !== THROWS) return false;
  const dt = t - a!.time[k] - THROW_LEAD;
  return dt >= 0 && dt < GONE_S;
}

/** Person `p`'s action at `t` in `match` (`ACTION`, `THROWS`, `SLASHES`) and how far into it (0..1); none: [0, 0]. */
export function actionAt(a: PersonActions | null, p: number, t: number, match = ANY_MATCH): [number, number] {
  const lo = lastAt(a, p, t, match);
  if (lo < 0 || !a) return [0, 0];
  const c = a.code[lo];
  const dt = t - a.time[lo];
  const own = a.span[lo];
  const span = own > 0 ? own : c === ACTION.fire ? FIRE_S : c === ACTION.reload ? RELOAD_S : c === THROWS ? THROW_S : c === SLASHES ? SLASH_S : USE_S;
  if (dt > span) return [0, 0];
  // A plant or defuse: kneeling down over its first half second, up again over its last.
  const k = c === ACTION.use ? Math.min(1, dt / Math.min(0.5, span / 2), (span - dt) / Math.min(0.5, span / 2)) : dt / span;
  return [c, Math.max(0, Math.min(1, k))];
}

/**
 * The arms a row's flags hold (`CUFFED_COLUMNS`, `SURRENDER_COLUMNS`): bound behind the back before hands up (who is
 * cuffed gave up first); none: [0, 0]. The flags are whole: the arms are there at once.
 */
/**
 * Reads a yes/no column by row, 1 where it says yes: as it is when numeric; a category column ("1"/"0", "true"/"false",
 * "yes"/"no": a file's 0/1 flags may load as categories) through its words. Null where there is none.
 */
export function flagColumn(a: { kind: string; data: ArrayLike<number>; categories?: readonly string[] | null } | undefined): RowRead | null {
  if (!a) return null;
  const read = keptReader(a);
  if (a.kind !== 'category') return read;
  const yes = (a.categories ?? []).map((c) => (/^(1|true|yes|y|on)$/i.test(String(c).trim()) || Number(c) > 0 ? 1 : 0));
  return (r) => yes[read(r)] ?? 0;
}

/** Source 2's number for moving on a ladder (`MOVETYPE_LADDER`). */
const MOVE_LADDER = 9;
/**
 * Per row 1 on a ladder (`CLIMB_COLUMNS`): a flag, or a movement type by its word or Source 2's number; a row that does
 * not say (a shot's, a throw's) as its person's row before. Null where none ever is.
 */
export function climbColumn(attrs: readonly ({ name: string } & WordColumn)[], person: ArrayLike<number> | null = null, persons = 1): Uint8Array | null {
  for (const name of CLIMB_COLUMNS) {
    const a = attrs.find((x) => x.name.trim().toLowerCase() === name);
    if (!a) continue;
    const type = name.startsWith('move');
    const says = (v: string | number) => (type ? Number(v) === MOVE_LADDER || /ladder|climb/i.test(String(v)) : /^(true|yes|y|on)$/i.test(String(v).trim()) || Number(v) > 0);
    const words = a.kind === 'category' ? (a.categories ?? []).map((c) => (/^(|none|nan|null)$/i.test(String(c).trim()) ? -1 : says(c) ? 1 : 0)) : null;
    if (words && !words.includes(1)) continue;
    const last = new Uint8Array(Math.max(1, persons));
    const out = new Uint8Array(rowsIn(a));
    const read = rowReader(a);
    let any = false;
    for (let i = 0; i < out.length; i++) {
      const x = read(i);
      const v = words ? (words[x] ?? -1) : Number.isNaN(x) ? -1 : says(x) ? 1 : 0;
      const p = person ? person[i] : 0;
      out[i] = v < 0 ? (person && p < last.length ? last[p] : 0) : v;
      if (p < last.length) last[p] = out[i];
      any ||= v > 0;
    }
    if (any) return out;
  }
  return null;
}

/** Seconds onto a ladder and off it. */
export const CLIMB_S = 0.25;

export function heldArms(cuffed: RowRead | null, surrender: RowRead | null, row: number): [number, number] {
  if (row < 0) return [0, 0];
  if (cuffed && cuffed(row) > 0) return [ACTION.cuffed, 1];
  if (surrender && surrender(row) > 0) return [ACTION.surrender, 1];
  return [0, 0];
}

/**
 * The `WEAPON` state a weapon-state word names (`weaponState` of Ready or Not tables and others like it): `ads`,
 * `high_ready`, `low_ready`, `holstered`, `ready` (carried at the hip), in any case and spelling; 0 for any other word
 * (nothing known: the arms swing as they walk).
 */
export function weaponCode(word: string): number {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w === 'ads' || w.startsWith('aim')) return WEAPON.ads;
  if (w.startsWith('high')) return WEAPON.high;
  if (w.startsWith('low')) return WEAPON.low;
  if (w.startsWith('holster') || w === 'stowed' || w === 'away') return WEAPON.holstered;
  if (w === 'ready' || w === 'hip' || w === 'drawn' || w === 'carry' || w === 'carried') return WEAPON.ready;
  return 0;
}

type WordColumn = { kind: string; data: ArrayLike<number>; categories?: readonly string[] | null };

/** Whether a behaviour word (`BEHAVIOUR_COLUMNS`, the game's own) says the person cowers: `cowering`, `cower`, `cowered`. */
export function cowers(word: string): boolean {
  return /^cower/.test(String(word ?? '').toLowerCase().replace(/[^a-z]/g, ''));
}

/**
 * A weapon-state word column as `WEAPON` codes a row (category columns only), `WEAPON.cower` where the behaviour column
 * (the game's own word) says the person cowers; null where neither says anything.
 */
export function weaponCodes(a: WordColumn | undefined, behaviour?: WordColumn | undefined): Uint8Array | null {
  const codes = a && a.kind === 'category' ? (a.categories ?? []).map((c) => weaponCode(String(c))) : null;
  const cower = behaviour && behaviour.kind === 'category' ? (behaviour.categories ?? []).map((c) => cowers(String(c))) : null;
  const any = (codes && codes.some((c) => c > 0)) || (cower && cower.some((c) => c));
  if (!any) return null;
  const n = rowsIn((a ?? behaviour)!);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = cower && cower[cell(behaviour!, i)] ? WEAPON.cower : codes ? (codes[cell(a!, i)] ?? 0) : 0;
  return out;
}

/** A dataset's arm codes a row: its weapon-state and behaviour columns (`weaponCodes`). */
export function armCodes(attrs: readonly ({ name: string } & WordColumn)[]): Uint8Array | null {
  const find = (names: readonly string[]) => attrs.find((x) => names.includes(x.name.trim().toLowerCase()));
  const said = weaponCodes(find(WEAPON_STATE_COLUMNS), find(BEHAVIOUR_COLUMNS));
  if (said) return said;
  // Only whether they aim: at the eye, else carried at the ready; a row that does not say it: not known.
  const a = find(AIMING_COLUMNS);
  const aims = flagColumn(a);
  if (!a || !aims) return null;
  const known = a.kind === 'category' ? (a.categories ?? []).map((c) => String(c).trim() !== '') : null;
  let any = false;
  const out = new Uint8Array(rowsIn(a));
  for (let i = 0; i < out.length; i++) {
    const v = aims(i);
    if (known ? !known[cell(a, i)] : !(v >= 0)) continue;
    any ||= v > 0;
    out[i] = v > 0 ? WEAPON.ads : WEAPON.ready;
  }
  return any ? out : null;
}

/** Seconds the arms take from one way of holding the weapon to another, and to put the hands up. */
export const ARMS_S = 0.25;
export const HANDS_UP_S = 0.5;

/** What one person's rows said last and before that, about a moment (`changeAt`). */
export interface Change {
  now: number;
  before: number;
  /** The share of the change done, 1: long ago. */
  share: number;
}

/**
 * What `of` says in the last of a person's rows (`rows[from..to]`, in time order) at or before `t`, and whether that
 * changed within the last `span` seconds: the way between two states depends on the rows alone.
 */
export function changeAt(time: ArrayLike<number>, r: { rows: ArrayLike<number>; from: number; to: number }, t: number, span: number, of: (row: number) => number): Change {
  let lo = r.from;
  let hi = r.to;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (time[r.rows[m]] <= t) lo = m;
    else hi = m;
  }
  if (r.to <= r.from) return { now: 0, before: 0, share: 1 };
  const now = of(r.rows[lo]);
  for (let k = lo; k > r.from && time[r.rows[k]] > t - span; k--) {
    const before = of(r.rows[k - 1]);
    if (before !== now) return { now, before, share: Math.max(0, Math.min(1, (t - time[r.rows[k]]) / span)) };
  }
  return { now, before: now, share: 1 };
}

const eased = (x: number) => x * x * (3 - 2 * x);

/**
 * The arms on their way from one `WEAPON` state to the next, as the pose word's action and progress: between the ready,
 * the eye, low and high straight or by the ready; any other change (put away, another item in the hands) is there at once.
 */
export function armsBetween(c: Change): [number, number] {
  const goes = (x: number) => x === WEAPON.ready || (WEAPON_WAYS as readonly number[]).includes(x);
  if (!c.now) return [0, 0];
  if (c.share >= 1 || !goes(c.now) || !goes(c.before)) return [ACTION.weapon, c.now / 63];
  const s = eased(c.share);
  const raw = c.now === WEAPON.ready ? weaponWay(c.before, 1 - s) : c.before === WEAPON.ready ? weaponWay(c.now, s) : s < 0.5 ? weaponWay(c.before, 1 - 2 * s) : weaponWay(c.now, 2 * s - 1);
  return [ACTION.weapon, raw / 63];
}

/** Another item in the hands: it comes up from below (`c`: what the hands held, by any number). */
export function armsWithNew(code: number, c: Change): [number, number] {
  return c.share < 1 && code === WEAPON.ready ? [ACTION.weapon, weaponWay(WEAPON.low, 1 - eased(c.share)) / 63] : [ACTION.weapon, code / 63];
}

/** A throw's or a slash's action and progress (`actionAt`) as the pose word's. */
export function swingArms(act: number, progress: number): [number, number] {
  return [ACTION.fire, swingPart(act === SLASHES ? SLASH_FROM + (1 - SLASH_FROM) * progress : progress) / 63];
}

/** A shot's progress with the way the weapon is held in it (`firePart`). */
export function shotFrom(code: number, progress: number): number {
  return firePart(code >= EMPTY_HANDS ? 0 : code, progress) / 63;
}

/** How a row's hands hold the weapon, as the pose word's action and progress (the state in 63rds); none: [0, 0]. */
export function weaponArms(codes: ArrayLike<number> | null, row: number): [number, number] {
  if (!codes || row < 0) return [0, 0];
  const c = codes[row];
  return c > 0 ? [ACTION.weapon, c / 63] : [0, 0];
}
