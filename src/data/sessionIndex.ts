/**
 * The rows of each session, in row order, for all sessions at once: worked
 * out between frames after a load (`ui/replay/warmMatch.ts`), so playing one
 * match of a many-match load (the Match tab opening on one) takes its list
 * as it is, not from a pass over every row in that frame.
 */

import type { Dataset } from "../state/types";
import { shared, type SliceJob } from "./slices";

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

/** The list last read off the rows without the index, by session column: asked for twice as a match opens. */
const readOff = new WeakMap<
  ArrayLike<number>,
  { session: number; count: number; rows: Int32Array }
>();

/** Session `session`'s rows, from the index or read off every row; null without sessions. */
export function sessionRowsNow(d: Dataset, session: number): Int32Array | null {
  const { sessionId, sessionRows, count } = d;
  if (!sessionId) return null;
  // Worked out between frames after the load: the list as it is.
  const indexed = sessionRowsFromIndex(d, session);
  if (indexed) return indexed;
  const had = readOff.get(sessionId);
  if (had && had.session === session && had.count === count) return had.rows;
  const rows = readRows(sessionId, sessionRows, count, session);
  readOff.set(sessionId, { session, count, rows });
  return rows;
}

function readRows(
  sessionId: ArrayLike<number>,
  sessionRows: ArrayLike<number> | null | undefined,
  count: number,
  session: number,
): Int32Array {
  // The count the load kept, as the list's size: one pass over every row, not two, as the Match tab opens on a
  // match. A count that falls short (a dataset made from another) is counted again.
  const hint =
    sessionRows && session < sessionRows.length ? sessionRows[session] : -1;
  if (hint >= 0) {
    const list = new Int32Array(hint);
    let k = 0;
    let i = 0;
    for (; i < count; i++) {
      if (sessionId[i] !== session) continue;
      if (k === hint) break;
      list[k++] = i;
    }
    if (i === count) return k === hint ? list : list.subarray(0, k);
  }
  let n = 0;
  for (let i = 0; i < count; i++) if (sessionId[i] === session) n++;
  const list = new Int32Array(n);
  n = 0;
  for (let i = 0; i < count; i++) if (sessionId[i] === session) list[n++] = i;
  return list;
}

const jobs = new WeakMap<ArrayLike<number>, SliceJob<SessionIndex>>();

/** The index, a step at a time (`soon`/`inFrames`); null without a session column. */
export function* sessionIndexSteps(d: Dataset): SliceJob<SessionIndex | null> {
  const sid = d.sessionId;
  if (!sid) return null;
  const hit = cache.get(sid);
  // Of a dataset with fewer or more rows on the same column.
  if (hit && hit.rows.length !== d.count) cache.delete(sid);
  const ix = yield* shared(cache, jobs, sid, () => makeIndex(d, sid));
  return ix.rows.length === d.count ? ix : yield* makeIndex(d, sid);
}

function* makeIndex(d: Dataset, sid: NonNullable<Dataset["sessionId"]>): SliceJob<SessionIndex> {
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
  return { start, rows };
}
