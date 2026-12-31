/**
 * How long somebody who died is still seen lying there. A recording mostly writes nothing of a dead player (Dota, Rainbow
 * Six: the last position is the one they died at), and with their data the figure went half a second after the death, in
 * the middle of its fall. So a body lies where it fell: in games with rounds until the round is over, as the games
 * leave it, elsewhere `BODY_S` seconds, and never past the moment they are alive again.
 *
 * Only who died on foot: an aircraft shot down does not hang in the air where its data ends.
 */

import type { Dataset } from '../state/types';
import { deathsOf, deathsSoon, inMatch, type Deaths } from './deaths';
import { personRows } from './flight';
import { positionRows } from './positionRows';
import { ANY_MATCH, matchIdsOf } from './matchRows';
import { unitsPerMetreOf } from './worldUnits';

/** Seconds a body lies in data without rounds: the longest falls of the games' own clips and a look at it. */
export const BODY_S = 5;
/** Seconds a body fades over at the end. */
export const BODY_FADE_S = 0.5;
/** Faster than this just before (m/s) is no one on foot. */
export const ON_FOOT_MPS = 20;

export interface Bodies {
  deaths: Deaths;
  /** Per dead span (`Deaths.from`), when its body is gone; its start where none lies. */
  until: Float64Array;
}

const cache = new WeakMap<Deaths, Bodies>();

/** Every body of the data (`Bodies`). Worked out once. */
export function bodiesOf(d: Dataset): Bodies {
  const deaths = deathsOf(d);
  const hit = cache.get(deaths);
  if (hit) return hit;
  const until = Float64Array.from(deaths.from);
  const idx = deaths.any ? personRows(d) : null;
  const time = d.time;
  if (idx && time) {
    const { own, ids } = positionRows(d);
    const matchAt = matchIdsOf(d).at;
    const rounds = d.attrs.some((a) => /^round$/i.test(a.name.trim()));
    const fast = ON_FOOT_MPS * unitsPerMetreOf(d);
    for (let p = 0; p + 1 < deaths.start.length; p++) {
      let k = idx.start[p];
      let match = ANY_MATCH;
      for (let s = deaths.start[p]; s < deaths.start[p + 1]; s++) {
        const from = deaths.from[s];
        // Another match's deaths: from its start again, by its own rows.
        if (deaths.match && deaths.match[s] !== match) {
          match = deaths.match[s];
          k = idx.start[p];
        }
        // The last two positions of their own at the death: how fast they were.
        while (k < idx.start[p + 1] && time[idx.rows[k]] <= from) k++;
        let b = -1;
        let a = -1;
        for (let i = k - 1; i >= idx.start[p] && a < 0; i--) {
          const r = idx.rows[i];
          if (match !== ANY_MATCH && matchAt(r) !== match) continue;
          if (own && ids && own[ids(r)] !== 1) continue;
          if (b < 0) b = r;
          else if (time[r] < time[b] - 0.05) a = r;
        }
        if (b < 0) continue;
        if (a >= 0 && Math.hypot(d.px[b] - d.px[a], d.py[b] - d.py[a], d.pz[b] - d.pz[a]) > fast * (time[b] - time[a])) continue;
        until[s] = Math.min(deaths.to[s], rounds ? Infinity : from + BODY_S);
      }
    }
  }
  const out = { deaths, until };
  cache.set(deaths, out);
  return out;
}

/** For the frame: null while the deaths are worked out a slice a frame. */
export function bodiesSoon(d: Dataset): Bodies | null {
  return deathsSoon(d) ? bodiesOf(d) : null;
}

/** How much of person `p`'s body shows at `t` in `match`: 1 while it lies there, less while it fades, 0 for none. */
export function bodyAt(b: Bodies, p: number, t: number, match = ANY_MATCH): number {
  const { start, from, to } = b.deaths;
  for (let s = start[p]; s < start[p + 1]; s++) {
    if (t < from[s] || t >= to[s] || !inMatch(b.deaths, s, match)) continue;
    const left = b.until[s] - t;
    // Alive again at that moment: there until then, with no fade.
    return left <= 0 ? 0 : b.until[s] === to[s] ? 1 : Math.min(1, left / BODY_FADE_S);
  }
  return 0;
}
