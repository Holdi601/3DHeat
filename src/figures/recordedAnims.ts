/**
 * The game's own animation a row names (`detail` "animation <name>", Ready or Not's recorder), for every moment it
 * names one: a reload, a magazine check, a raised weapon, evidence picked up, cuffing, a pushed door, a flashbang's
 * blinding, giving up, a hit. Played over the upper body from the game's clip of the same name (`action/<name>` in the
 * model pack's clips) where the pack has it; one the pack lacks leaves the figure's own movement. Per person, in time order.
 */

import type { Dataset } from '../state/types';
import { personRowsSteps } from '../data/flight';
import { rowsOf } from '../state/lineage';
import { sliced, type SliceJob } from '../data/slices';
import { cell } from '../data/packed';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';

/** Every event row may name an animation but the plain position rows (which never do). */
const NOT_EVENTS = /^position$/i;
const ANIMATION = /^animation\s+(\S+)/i;
/** The clip name a recorded animation goes by in the pack. */
export const actionClip = (anim: string) => `action/${anim.toLowerCase()}`;
/** Where the pack lacks a weapon's own clip (the game keeps some in a form not read yet: the G3's), the generic one. */
const FALLBACK: Record<string, string> = { reload: 'swat/reload', magcheck: 'swat/magCheck' };

export interface RecordedAnims {
  /** Per person, where its animations start in `time` and `name`; `start[p + 1]` where they end. */
  start: Int32Array;
  time: Float64Array;
  /** The pack clip's name (`actionClip`). */
  clip: string[];
  /** Its generic stand-in clip by the event (`FALLBACK`), '' for none. */
  fallback: string[];
  /** Of which match each is, where several are loaded (`data/matchRows.ts`): they run on one clock. */
  match?: Int32Array;
}

const cache = new WeakMap<object, RecordedAnims>();
const jobs = new WeakMap<object, SliceJob<RecordedAnims>>();
const STEP_ROWS = 1 << 15;

/** The animations once read, null while they are read a slice a frame. */
export function recordedAnimsSoon(d: Dataset): RecordedAnims | null {
  return sliced(cache, jobs, rowsOf(d), () => recordedAnimsSteps(d)) ?? null;
}

function* recordedAnimsSteps(d: Dataset): SliceJob<RecordedAnims> {
  const persons = Math.max(1, d.personLabels.length);
  const none: RecordedAnims = { start: new Int32Array(persons + 1), time: new Float64Array(0), clip: [], fallback: [] };
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const det = d.attrs.find((a) => a.kind === 'category' && a.categories && /^detail$/i.test(a.name.trim())) ?? null;
  const wanted = ev ? ev.categories!.map((c) => !NOT_EVENTS.test(c.trim())) : null;
  if (!ev || !det || !wanted?.some(Boolean) || !d.personId || !d.time) return none;
  const names = det.categories!.map((c) => ANIMATION.exec(c.trim())?.[1] ?? '');
  const idx = yield* personRowsSteps(d);
  if (!idx) return none;
  const start = new Int32Array(persons + 1);
  const T: number[] = [];
  const C: string[] = [];
  const F: string[] = [];
  const M: number[] = [];
  const matches = matchIdsOf(d);
  let done = 0;
  for (let p = 0; p < persons; p++) {
    for (let k: number = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[k];
      if (!wanted[cell(ev, r)]) continue;
      const n = names[cell(det, r)];
      if (!n) continue;
      // The same animation twice at one moment (the recorder writes some on two channels): once.
      const m = matches.at(r);
      if (T.length > start[p] && T[T.length - 1] === d.time[r] && C[C.length - 1] === actionClip(n) && M[M.length - 1] === m) continue;
      let i = T.length;
      while (i > start[p] && T[i - 1] > d.time[r]) i--;
      T.splice(i, 0, d.time[r]);
      C.splice(i, 0, actionClip(n));
      M.splice(i, 0, m);
      F.splice(i, 0, FALLBACK[ev.categories![cell(ev, r)].trim().toLowerCase()] ?? '');
    }
    start[p + 1] = T.length;
  }
  return { start, time: Float64Array.from(T), clip: C, fallback: F, ...(matches.count ? { match: Int32Array.from(M) } : {}) };
}

/** The recorded animation playing for person `p` at `t` in `match` whose clip `seconds` says how long (0: none in the pack): its clip and how far 0..1; null: none. */
export function recordedAnimAt(a: RecordedAnims | null, p: number, t: number, seconds: (clip: string) => number, match = ANY_MATCH): { clip: string; at: number } | null {
  if (!a || p < 0 || p + 1 >= a.start.length) return null;
  for (let i = a.start[p + 1] - 1; i >= a.start[p]; i--) {
    if (a.time[i] > t) continue;
    if (a.match && match !== ANY_MATCH && a.match[i] !== match) continue;
    const own = seconds(a.clip[i]) > 0;
    const clip = own ? a.clip[i] : a.fallback[i];
    const s = clip ? seconds(clip) : 0;
    // No clip for it: the one before may still be playing (a hit during a reload).
    if (!(s > 0)) continue;
    const at = (t - a.time[i]) / s;
    return at <= 1 ? { clip, at } : null;
  }
  return null;
}
