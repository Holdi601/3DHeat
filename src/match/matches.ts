/**
 * The matches in the loaded replay data, whatever the game: the values of a
 * `match` column (CS2, War Thunder), else of the column a load of several
 * files adds (`Source file`), else its sessions (a Tacview recording each),
 * else the whole of it as one match. Picking some of them: `pick.ts`.
 */

import { SOURCE_COLUMN } from '../data/builder';
import { matchColumn, sessionsAreMatches } from '../data/matchColumn';
import { beginsWithName } from '../data/matchNames';
import { rowsOf } from '../state/lineage';
import type { Bounds, Dataset, FilterSpec } from '../state/types';
import { cell, type RowRead, rowReader } from '../data/packed';

export { matchColumn };

export interface MatchEntry {
  /** The column's category index, or the session index; 0 for the whole. */
  index: number;
  id: string;
  start: number;
  end: number;
  rows: number;
  /** The file its rows came from (`fileStem`), where the load says so: a match file's name is not always the match's. */
  file?: string;
  /** Where its rows are, world units: what the camera frames when it is picked. */
  bounds: Bounds;
}

export interface MatchSet {
  via: 'column' | 'session' | 'whole';
  /** The column, for `column`. */
  column?: string;
  entries: MatchEntry[];
}

const cache = new WeakMap<Dataset, MatchSet>();

/** A match file's name without its endings: what its container, table, match document and sidecars have in common. */
export function fileStem(name: string): string {
  return name.replace(/^.*[\\/]/, '').replace(/(\.match\.json|\.(objectives|influences)\.(parquet|pq)|\.3dheat|\.parquet|\.pq|\.json)$/i, '');
}

/** Whether a match file (its document's own name for the match, or its file's) is of the match `e`. */
export function isOfMatch(e: { id: string; file?: string }, match: string, file?: string): boolean {
  if (!match) return false;
  return beginsWithName(e.id, match) || (!!e.file && (e.file === match || e.file === file));
}

/** Those of `entries` a match file is of: the one of just its name, else those whose names go on behind it (its rounds). */
export function entriesOfMatch<E extends { id: string; file?: string }>(entries: readonly E[], match: string, file?: string): E[] {
  const same = entries.find((e) => e.id === match);
  return same ? [same] : entries.filter((e) => isOfMatch(e, match, file));
}

/**
 * Kept by the rows (`rowsOf`): the ground fit's new heights make no new set. Their `bounds` hold the heights of the
 * dataset that made them; `pickMatches` takes the heights of the one it is given.
 */
export function matchesOf(d: Dataset): MatchSet {
  const g = matchesSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Rows gone through between yields of `matchesSteps` (a few milliseconds' worth). */
const STEP_ROWS = 1 << 18;

/**
 * `matchesOf` a step at a time, for the frames' slices (`data/slices.ts`): the spans of 17 battles' 4 million rows
 * held the frame the data came in for 45 ms.
 */
export function* matchesSteps(d: Dataset): Generator<void, MatchSet, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  let out: MatchSet;
  const column = matchColumn(d);
  if (d.series) {
    // The sessions of one campaign round, one after another: one match, watched whole.
    out = { via: 'whole', entries: [{ index: 0, id: d.series.campaign, start: d.timeRange[0], end: d.timeRange[1], rows: d.whole?.rows ?? d.count, bounds: d.bounds }] };
  } else if (column) {
    const a = d.attrs.find((x) => x.name === column)!;
    out = { via: 'column', column, entries: (yield* groups(d, rowReader(a), a.categories!)).filter((e) => e.id !== '') };
  } else if (d.sessionId && (d.sessionLabels.length > 1 || sessionsAreMatches(d))) {
    out = { via: 'session', entries: yield* groups(d, rowReader({ data: d.sessionId }), d.sessionLabels) };
  } else {
    out = { via: 'whole', entries: [{ index: 0, id: d.sessionLabels[0] ?? d.name, start: d.timeRange[0], end: d.timeRange[1], rows: d.whole?.rows ?? d.count, bounds: d.bounds }] };
  }
  // Another asker may have worked it out meanwhile: the first set stays (askers compare them by identity).
  const had = cache.get(rowsOf(d));
  if (had) return had;
  cache.set(rowsOf(d), out);
  return out;
}

/** Each group's time span, rows and extent, in one pass; the empty ones left out. */
function* groups(d: Dataset, ids: RowRead, labels: string[]): Generator<void, MatchEntry[], void> {
  const n = labels.length;
  const start = new Float64Array(n).fill(Infinity);
  const end = new Float64Array(n).fill(-Infinity);
  const rows = new Float64Array(n);
  const first = new Int32Array(n).fill(-1);
  // A few rows picked out of many each stand for some.
  const weight = d.whole?.weight;
  const b = new Float64Array(n * 6);
  for (let c = 0; c < n; c++) b.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], c * 6);
  for (let from = 0; from < d.count; from += STEP_ROWS) {
    if (from) yield;
    const to = Math.min(d.count, from + STEP_ROWS);
    for (let i = from; i < to; i++) {
      const c = ids(i);
      if (first[c] < 0) first[c] = i;
      rows[c] += weight ? weight[i] : 1;
      const t = d.time ? d.time[i] : 0;
      if (t < start[c]) start[c] = t;
      if (t > end[c]) end[c] = t;
      const o = c * 6;
      const x = d.px[i];
      const y = d.py[i];
      const z = d.pz[i];
      if (x < b[o]) b[o] = x;
      if (y < b[o + 1]) b[o + 1] = y;
      if (z < b[o + 2]) b[o + 2] = z;
      if (x > b[o + 3]) b[o + 3] = x;
      if (y > b[o + 4]) b[o + 4] = y;
      if (z > b[o + 5]) b[o + 5] = z;
    }
  }
  const source = d.attrs.find((a) => a.name === SOURCE_COLUMN && a.kind === 'category' && a.categories);
  return labels
    .map((id, index) => {
      const o = index * 6;
      const file = source && rows[index] ? fileStem(source.categories![cell(source, first[index])] ?? '') : '';
      return { index, id, ...(file ? { file } : {}), start: start[index], end: end[index], rows: rows[index], bounds: { minX: b[o], minY: b[o + 1], minZ: b[o + 2], maxX: b[o + 3], maxY: b[o + 4], maxZ: b[o + 5] } };
    })
    .filter((e) => e.rows > 0);
}

/** The matches picked now: indices, or null for all of them. */
export function pickedMatches(set: MatchSet, filters: FilterSpec[], session: number): number[] | null {
  if (set.via === 'column') {
    const f = filters.find((x) => x.kind === 'categories' && x.column === set.column);
    return f && f.kind === 'categories' ? f.allowed : null;
  }
  if (set.via === 'session') return session >= 0 ? [session] : null;
  return null;
}

/** How `matchesOf` tells the matches apart, without going through the rows (as `matchesOf` would, for their spans). */
function matchShape(d: Dataset): Pick<MatchSet, 'via' | 'column'> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  if (d.series) return { via: 'whole' };
  const column = matchColumn(d);
  if (column) return { via: 'column', column };
  if (d.sessionId && (d.sessionLabels.length > 1 || sessionsAreMatches(d))) return { via: 'session' };
  return { via: 'whole' };
}

/** Whether each match is also a session of the data, so the replay can play one alone. */
export function matchesAreSessions(d: Dataset, set: Pick<MatchSet, 'via' | 'column'> = matchShape(d)): boolean {
  if (set.via === 'session') return true;
  if (set.via !== 'column' || !d.sessionId) return false;
  const role = d.roleColumns?.session;
  return !!role && role.trim().toLowerCase() === set.column!.trim().toLowerCase();
}
