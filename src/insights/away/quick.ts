/**
 * The rows the match story is told from, picked out of all of them: what happened (every row that is not plain
 * walking), and of the walking only the rows at which something about a person changes - first and last seen, another
 * match, round, side or vehicle, back from the dead. A few rows in a hundred, copied over before the rest, so the
 * first findings are there in seconds however many rows a load has. The search over all rows goes on behind it and
 * its answer replaces this one.
 */

import { CANON } from '../../data/canonical';
import { DEATH_EVENT, REVIVE_EVENT, SETTLE } from '../../data/deaths';
import { matchColumn } from '../../data/matchColumn';
import { copyRows, keptColumn } from '../../data/packed';
import type { AttributeColumn, Dataset } from '../../state/types';
import type { Insight } from '../types';

/** Rows a step. */
const BLOCK = 1 << 15;
const ALIVE = /^(alive|is_?alive)$/i;
const HEALTH = /^(health|hp|hit_?points)$/i;
export const ROUND = /^round(.?(number|no|index|id))?$/i;
export const VEHICLE = /^vehicle(.?(short|display)?.?name)?$/i;

/**
 * Findings told alike from these rows and from all: they count kills, deaths, wins and things taken. A vehicle is held
 * against its like, and what a track is may only its speed say.
 */
export const toldFromFew = (i: Insight): boolean => !i.kind.startsWith('story.vehicle') && (i.claims ?? []).length > 0 && i.claims!.every((c) => ['kills', 'deaths', 'wins', 'taken', 'alive'].includes(c.what));

/** Those rows, in order; null where the data has no events, people or time to tell a story by. */
export function* tellingRows(ds: Dataset): Generator<void, Uint32Array | null, void> {
  const { time, personId, teamId, sessionId } = ds;
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const walk = ev ? ev.categories!.indexOf('position') : -1;
  if (!ev || walk < 0 || !time || !personId) return null;
  const find = (re: RegExp) => ds.attrs.find((a) => re.test(a.name.trim())) ?? null;
  const raw = ds.attrs.find((a) => a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const death = raw?.categories!.map((c) => DEATH_EVENT.test(c.trim())) ?? null;
  const revive = raw?.categories!.map((c) => REVIVE_EVENT.test(c.trim())) ?? null;
  const alive = find(ALIVE);
  const yes = alive?.categories?.map((c) => (/^(1|true|yes|alive)$/i.test(c.trim()) ? 1 : /^(0|false|no|dead)$/i.test(c.trim()) ? 0 : NaN)) ?? null;
  const health = ds.attrs.find((a) => !a.categories && HEALTH.test(a.name.trim())) ?? null;
  const of = matchColumn(ds);
  // What a person's rows are told apart by: another value in any of these is a row to keep, and the one before it.
  const parts = [of ? ds.attrs.find((a) => a.name === of) : null, find(ROUND), ds.attrs.find((a) => a.categories && VEHICLE.test(a.name.trim()))].filter((a): a is AttributeColumn => !!a);
  const P = ds.personLabels.length;
  const last = new Int32Array(P).fill(-1);
  const was = [...parts, null, null].map(() => new Float32Array(P).fill(NaN));
  /** When each died, while they are not back. */
  const since = new Float64Array(P).fill(NaN);
  /** A bit a row: kept. */
  const kept = new Uint32Array((ds.count >>> 5) + 1);
  const mark = (r: number) => (kept[r >>> 5] |= 1 << (r & 31));
  for (let lo = 0; lo < ds.count; lo += BLOCK) {
    if (lo) yield;
    const hi = Math.min(ds.count, lo + BLOCK);
    const kind = copyRows(ev, lo, hi);
    const event = raw ? copyRows(raw, lo, hi) : null;
    const lives = alive ? copyRows(alive, lo, hi) : null;
    const hp = health ? copyRows(health, lo, hi) : null;
    const cols: (ArrayLike<number> | null)[] = parts.map((a) => copyRows(a, lo, hi));
    cols.push(teamId ? teamId.subarray(lo, hi) : null, sessionId ? sessionId.subarray(lo, hi) : null);
    for (let j = 0, r = lo; r < hi; j++, r++) {
      const p = personId[r];
      let keep = kind[j] !== walk;
      let turned = last[p] < 0;
      for (let c = 0; c < cols.length; c++) {
        const col = cols[c];
        if (!col) continue;
        const v = col[j];
        if (was[c][p] !== v && (v === v || was[c][p] === was[c][p])) {
          was[c][p] = v;
          turned = true;
        }
      }
      if (turned) {
        keep = true;
        // Another match, round or side: dead in the one before says nothing here.
        since[p] = NaN;
        if (last[p] >= 0) mark(last[p]);
      }
      const t = time[r];
      let state = lives ? (yes ? yes[lives[j]] : lives[j]) : NaN;
      if (state < 0) state = NaN;
      if (state !== state && hp) state = hp[j];
      const e = event ? event[j] : -1;
      if (since[p] !== since[p]) {
        if ((death && e >= 0 && death[e]) || state <= 0) {
          since[p] = t;
          keep = true;
        }
      } else if ((revive && e >= 0 && revive[e]) || (!(state <= 0) && t > since[p] + SETTLE)) {
        since[p] = NaN;
        keep = true;
      }
      last[p] = r;
      if (keep) mark(r);
    }
  }
  yield;
  for (let p = 0; p < P; p++) if (last[p] >= 0) mark(last[p]);
  const out: Uint32Array[] = [];
  let n = 0;
  for (let lo = 0; lo < ds.count; lo += BLOCK) {
    const here: number[] = [];
    for (let w = lo >>> 5; w <= (Math.min(ds.count, lo + BLOCK) - 1) >>> 5; w++) for (let b = kept[w]; b; b &= b - 1) here.push((w << 5) + 31 - Math.clz32(b & -b));
    n += here.length;
    out.push(Uint32Array.from(here));
    yield;
  }
  const rows = new Uint32Array(n);
  n = 0;
  for (const l of out) {
    rows.set(l, n);
    n += l.length;
  }
  return n ? rows : null;
}

/** The dataset over those rows alone: its columns read from the whole one's. */
export function* rowsAlone(ds: Dataset, rows: Uint32Array): Generator<void, Dataset, void> {
  const n = rows.length;
  function* pick<T extends Float32Array | Uint32Array | Uint16Array>(a: T | null): Generator<void, T | null, void> {
    if (!a) return null;
    const out = new (a.constructor as new (n: number) => T)(n);
    for (let i = 0; i < n; i++) {
      out[i] = a[rows[i]];
      if ((i & 0xffff) === 0xffff) yield;
    }
    yield;
    return out;
  }
  return {
    ...ds,
    count: n,
    px: (yield* pick(ds.px))!,
    py: (yield* pick(ds.py))!,
    pz: (yield* pick(ds.pz))!,
    time: yield* pick(ds.time),
    personId: yield* pick(ds.personId),
    teamId: yield* pick(ds.teamId),
    sessionId: yield* pick(ds.sessionId),
    lifetime: null,
    yaw: null,
    pitch: null,
    pyTrue: undefined,
    fromRow: undefined,
    sessionRows: null,
    attrs: ds.attrs.map((a) => {
      const { name, kind, min, max, categories } = a;
      return keptColumn({ name, kind, min, max, ...(categories ? { categories } : {}) }, n, { kind: 'gather', order: rows, of: a });
    }),
  };
}
