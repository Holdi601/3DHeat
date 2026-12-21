/**
 * What a person is doing at a moment, for their figure's animation (`personRig.ts`): firing, reloading, planting
 * or defusing (using something on the ground), from a table's own event rows at that person, and how far into it.
 *
 * Event names (any table's `event` column): a shot (`fire`, `shot`, `weapon_fire`, `shoot`), a reload (`reload`,
 * `weapon_reload`), a plant or defuse begun (`plant`, `plant_begin`, `bomb_beginplant`, `defuse`, `defuse_begin`,
 * `bomb_begindefuse`, Siege's `defuser_plant` ...). Worked out once a dataset, a slice a frame (`data/slices.ts`).
 */

import type { Dataset } from '../state/types';
import { personRowsSteps } from '../data/flight';
import { rowsOf } from '../state/lineage';
import { sliced, type SliceJob } from '../data/slices';
import { ACTION } from './personRig';

const FIRE = /^(fire|fired|shot|shots|shoot|weapon_?fire|attack|gunshot)$/i;
const RELOAD = /^(weapon_?)?reload(ed|ing)?$/i;
const USE = /^(bomb_?)?(begin_?)?(plant|defuse)(_?(begin|start(ed)?))?$|^defuser_?(plant|pickup|disable)|^(plant|defuse)_?attempt/i;

/** Seconds a shot's recoil, a reload and a plant or defuse are shown. */
export const FIRE_S = 0.25;
export const RELOAD_S = 2.2;
export const USE_S = 4;

export interface PersonActions {
  /** Per person, where its events start in `time` and `code`; `start[p + 1]` where they end. */
  start: Int32Array;
  time: Float64Array;
  code: Uint8Array;
  any: boolean;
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

function* actionsSteps(d: Dataset): Generator<void, PersonActions, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const persons = Math.max(1, d.personLabels.length);
  const none: PersonActions = { start: new Int32Array(persons + 1), time: new Float64Array(0), code: new Uint8Array(0), any: false };
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim())) ?? null;
  const codes = ev ? ev.categories!.map((c) => (FIRE.test(c.trim()) ? ACTION.fire : RELOAD.test(c.trim()) ? ACTION.reload : USE.test(c.trim()) ? ACTION.use : 0)) : null;
  if (!ev || !codes || !codes.some(Boolean) || !d.personId || !d.time) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const idx = yield* personRowsSteps(d);
  if (!idx) {
    cache.set(rowsOf(d), none);
    return none;
  }
  const ids = ev.data as Uint32Array;
  const time = d.time;
  const start = new Int32Array(persons + 1);
  const T: number[] = [];
  const C: number[] = [];
  let done = 0;
  for (let p = 0; p < persons; p++) {
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      if (++done > STEP_ROWS) {
        done = 0;
        yield;
      }
      const r = idx.rows[k];
      const c = codes[ids[r]] ?? 0;
      if (!c) continue;
      T.push(time[r]);
      C.push(c);
    }
    start[p + 1] = T.length;
  }
  const out: PersonActions = { start, time: Float64Array.from(T), code: Uint8Array.from(C), any: T.length > 0 };
  cache.set(rowsOf(d), out);
  return out;
}

/** Person `p`'s action at `t` and how far into it (0..1); none: [0, 0]. */
export function actionAt(a: PersonActions | null, p: number, t: number): [number, number] {
  if (!a || !a.any || p < 0 || p + 1 >= a.start.length) return [0, 0];
  let lo = a.start[p];
  let hi = a.start[p + 1] - 1;
  if (hi < lo || a.time[lo] > t) return [0, 0];
  // The last event at or before t.
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (a.time[m] <= t) lo = m;
    else hi = m - 1;
  }
  const c = a.code[lo];
  const dt = t - a.time[lo];
  const span = c === ACTION.fire ? FIRE_S : c === ACTION.reload ? RELOAD_S : USE_S;
  if (dt > span) return [0, 0];
  // A plant or defuse: kneeling down over its first half second, up again over its last.
  const k = c === ACTION.use ? Math.min(1, dt / 0.5, (span - dt) / 0.5) : dt / span;
  return [c, Math.max(0, Math.min(1, k))];
}
