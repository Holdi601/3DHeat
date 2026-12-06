/**
 * The rows of each session, in row order, for all sessions at once: worked
 * out between frames after a load (`ui/replay/warmMatch.ts`), so playing one
 * match of a many-match load (the Match tab opening on one) takes its list
 * as it is, not from a pass over every row in that frame.
 */

import type { Dataset } from "../state/types";
import type { SliceJob } from "./slices";

export interface SessionIndex {
  /** Session `s`'s rows are `rows[start[s]]` to `rows[start[s + 1] - 1]`. */
  start: Int32Array;
  rows: Int32Array;
}

/** Rows gone through between the steps (a couple of milliseconds' worth). */
const STEP_ROWS = 1 << 18;

/** Kept by the session column: datasets that share it (the ground fit's) share the index. */
const cache = new WeakMap<ArrayLike<number>, SessionIndex>();

/** The index if it has been worked out, else null. */
export function sessionIndexOf(d: Dataset): SessionIndex | null {
  const ix = d.sessionId ? cache.get(d.sessionId) : undefined;
  // Of a dataset with as many rows (one sharing the column could have fewer).
  return ix && ix.rows.length === d.count ? ix : null;
}

/** Session `session`'s rows from the index, or null while there is none (or no such session). */
export function sessionRowsFromIndex(
  d: Dataset,
  session: number,
): Int32Array | null {
  const ix = sessionIndexOf(d);
  if (!ix || session < 0 || session + 1 >= ix.start.length) return null;
  return ix.rows.subarray(ix.start[session], ix.start[session + 1]);
}

/** The index, a step at a time (`soon`/`inFrames`); null without a session column. */
export function* sessionIndexSteps(d: Dataset): SliceJob<SessionIndex | null> {
  const sid = d.sessionId;
  if (!sid) return null;
  const hit = cache.get(sid);
  if (hit && hit.rows.length === d.count) return hit;
  const count = d.count;
  let sessions = Math.max(1, d.sessionLabels.length);
  let start = new Int32Array(sessions + 1);
  for (let i = 0; i < count; i++) {
    if (i && i % STEP_ROWS === 0) yield;
    const s = sid[i];
    if (s >= sessions) {
      // More sessions than labels: room for them.
      const more = new Int32Array(s + 2);
      more.set(start);
      start = more;
      sessions = s + 1;
    }
    start[s + 1]++;
  }
  yield;
  for (let s = 0; s < sessions; s++) start[s + 1] += start[s];
  const fill = start.slice(0, sessions);
  const rows = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    if (i && i % STEP_ROWS === 0) yield;
    rows[fill[sid[i]]++] = i;
  }
  const out = { start, rows };
  cache.set(sid, out);
  return out;
}
