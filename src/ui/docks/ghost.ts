/**
 * A second round over the one watched: which one it is, and where its players
 * were, to be drawn at the same second of their round. Picked by a click with
 * Ctrl held in the strip of rounds, or by "2nd round" and then a click.
 */

import { create } from 'zustand';
import type { SliceJob } from '../../data/slices';
import { deathsSteps, deadAt } from '../../data/deaths';
import { matchOfRow } from '../../data/matchRows';
import { personRowsSteps } from '../../data/flight';
import { positionRows } from '../../data/positionRows';
import type { RoundInfo } from '../../match/roundInfo';
import { rowsOf } from '../../state/lineage';
import type { Dataset } from '../../state/types';

interface Ghost {
  /** The dataset it is of (`Dataset.id`), so another one loaded has none. */
  of: string;
  /** The round (`RoundInfo.id`) laid over the one watched; null for none. */
  round: number | null;
  /** "2nd round" was pressed: the next round clicked is it. */
  waiting: boolean;
  /** The numbers of the round watched and of the one over it: what the heat sets against each other first. */
  pair: [number, number] | null;
}

export const useGhost = create<Ghost>(() => ({ of: '', round: null, waiting: false, pair: null }));

export const ghostOf = (g: Pick<Ghost, 'of' | 'round'>, d: { id: string } | null): number | null => (d && g.of === d.id ? g.round : null);

export const dropGhost = () => useGhost.setState({ round: null, waiting: false, pair: null });

/** A round clicked in the strip; true when the click was the second round's and not a change of round. */
export function clickRound(d: Dataset, id: number, watched: number, ctrl: boolean): boolean {
  const g = useGhost.getState();
  if (!ctrl && !g.waiting) return false;
  const now = ghostOf(g, d);
  // The same again takes it away; the one watched cannot lie over itself.
  useGhost.setState({ of: d.id, round: now === id || id === watched ? (id === watched ? now : null) : id, waiting: false });
  return true;
}

export interface GhostTrack {
  person: number;
  time: Float64Array;
  /** x, y, z by turns. */
  at: Float32Array;
}

/** Everyone's way through `r`, up to where they were knocked out. */
export function* ghostSteps(d: Dataset, r: Pick<RoundInfo, 'start' | 'end' | 'session'>): SliceJob<GhostTrack[]> {
  const idx = yield* personRowsSteps(rowsOf(d));
  const time = d.time;
  if (!idx || !time) return [];
  const deaths = yield* deathsSteps(d);
  // Where their shots struck stands on their rows too, often at the very time of their sample.
  const { own, ids } = positionRows(d);
  const out: GhostTrack[] = [];
  for (let p = 0; p < idx.start.length - 1; p++) {
    if ((p & 255) === 255) yield;
    const from: number = idx.start[p];
    const to: number = idx.start[p + 1];
    let lo: number = from;
    let hi = to;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (time[idx.rows[m]] < r.start) lo = m + 1;
      else hi = m;
    }
    const t: number[] = [];
    const at: number[] = [];
    for (let k: number = lo; k < to; k++) {
      const row = idx.rows[k];
      if (time[row] > r.end) break;
      if (r.session >= 0 && d.sessionId && d.sessionId[row] !== r.session) continue;
      if (own && own[ids!(row)] !== 1) continue;
      if (deadAt(deaths, p, time[row], matchOfRow(d, row))) {
        // The place of the knock-out is still theirs, what follows is not.
        if (t.length) break;
        continue;
      }
      if (t.length && time[row] <= t[t.length - 1]) continue;
      t.push(time[row]);
      at.push(d.px[row], d.py[row], d.pz[row]);
    }
    if (t.length) out.push({ person: p, time: Float64Array.from(t), at: Float32Array.from(at) });
  }
  return out;
}

/** Longest gap between two samples that is walked across, s: over it they were nowhere to be seen. */
const GAP = 3;

/** Where a track is at `t`, into `out`; false before it, after it and in a gap. */
export function ghostAt(g: GhostTrack, t: number, out: { x: number; y: number; z: number }): boolean {
  const n = g.time.length;
  if (t < g.time[0] || t > g.time[n - 1] + 0.25) return false;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (g.time[m] <= t) lo = m;
    else hi = m - 1;
  }
  const b = Math.min(n - 1, lo + 1);
  const span = g.time[b] - g.time[lo];
  if (span > GAP && t - g.time[lo] > 0.25) return false;
  const f = span > 0 ? Math.min(1, (t - g.time[lo]) / span) : 0;
  out.x = g.at[lo * 3] + (g.at[b * 3] - g.at[lo * 3]) * f;
  out.y = g.at[lo * 3 + 1] + (g.at[b * 3 + 1] - g.at[lo * 3 + 1]) * f;
  out.z = g.at[lo * 3 + 2] + (g.at[b * 3 + 2] - g.at[lo * 3 + 2]) * f;
  return true;
}
