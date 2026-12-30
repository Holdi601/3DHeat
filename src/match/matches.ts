/**
 * The matches in the loaded replay data, whatever the game: the values of a
 * `match` column (CS2, War Thunder), else of the column a load of several
 * files adds (`Source file`), else its sessions (a Tacview recording each),
 * else the whole of it as one match. And picking some of them: through the
 * filters for a column (several at once), through the played session for
 * sessions (one, or all).
 */

import { SOURCE_COLUMN } from '../data/builder';
import { useStore } from '../state/store';
import { rowsOf } from '../state/lineage';
import type { Bounds, Dataset, FilterSpec } from '../state/types';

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
  return name.replace(/^.*[\\/]/, '').replace(/(\.match\.json|\.objectives\.(parquet|pq)|\.3dheat|\.parquet|\.pq|\.json)$/i, '');
}

/** Whether a match file (its document's own name for the match, or its file's) is of the match `e`. */
export function isOfMatch(e: { id: string; file?: string }, match: string, file?: string): boolean {
  if (!match) return false;
  return e.id === match || e.id.startsWith(match) || (!!e.file && (e.file === match || e.file === file));
}

/** The column that says which match a row is of, if the data has one. */
export function matchColumn(d: Dataset): string | null {
  // The session column is the match (War Thunder's tables): the sessions are the matches.
  if (sessionsAreMatches(d)) return null;
  for (const name of ['match', 'Match', 'matchId', 'match_id', SOURCE_COLUMN]) {
    const a = d.attrs.find((x) => x.name === name && x.kind === 'category');
    if (a?.categories && a.categories.length > 0) return a.name;
  }
  return null;
}

/** Whether the data's sessions are named by a match column. */
function sessionsAreMatches(d: Dataset): boolean {
  return !!d.sessionId && d.sessionLabels.length > 0 && /^match(_?id)?$/i.test(d.roleColumns?.session?.trim() ?? '') && !d.attrs.some((a) => /^match(_?id)?$/i.test(a.name) && a.kind === 'category');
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
    out = { via: 'whole', entries: [{ index: 0, id: d.series.campaign, start: d.timeRange[0], end: d.timeRange[1], rows: d.count, bounds: d.bounds }] };
  } else if (column) {
    const a = d.attrs.find((x) => x.name === column)!;
    out = { via: 'column', column, entries: (yield* groups(d, a.data as Uint32Array, a.categories!)).filter((e) => e.id !== '') };
  } else if (d.sessionId && (d.sessionLabels.length > 1 || sessionsAreMatches(d))) {
    out = { via: 'session', entries: yield* groups(d, d.sessionId, d.sessionLabels) };
  } else {
    out = { via: 'whole', entries: [{ index: 0, id: d.sessionLabels[0] ?? d.name, start: d.timeRange[0], end: d.timeRange[1], rows: d.count, bounds: d.bounds }] };
  }
  // Another asker may have worked it out meanwhile: the first set stays (askers compare them by identity).
  const had = cache.get(rowsOf(d));
  if (had) return had;
  cache.set(rowsOf(d), out);
  return out;
}

/** Each group's time span, rows and extent, in one pass; the empty ones left out. */
function* groups(d: Dataset, ids: Uint32Array, labels: string[]): Generator<void, MatchEntry[], void> {
  const n = labels.length;
  const start = new Float64Array(n).fill(Infinity);
  const end = new Float64Array(n).fill(-Infinity);
  const rows = new Uint32Array(n);
  const first = new Uint32Array(n);
  const b = new Float64Array(n * 6);
  for (let c = 0; c < n; c++) b.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], c * 6);
  for (let from = 0; from < d.count; from += STEP_ROWS) {
    if (from) yield;
    const to = Math.min(d.count, from + STEP_ROWS);
    for (let i = from; i < to; i++) {
      const c = ids[i];
      if (!rows[c]++) first[c] = i;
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
      const file = source && rows[index] ? fileStem(source.categories![(source.data as Uint32Array)[first[index]]] ?? '') : '';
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

/**
 * Play `picked` (indices; null for every match): filter to them, or play the
 * session, and put the playhead at the start of the first. The figure replay
 * plays one session or all of them, so several picked matches are filtered
 * for the heat and all played back.
 */
export function pickMatches(d: Dataset, picked: number[] | null): Bounds | null {
  const set = matchesOf(d);
  const s = useStore.getState();
  const chosen = picked === null ? set.entries : set.entries.filter((e) => picked.includes(e.index));
  if (set.via === 'column') {
    const rest = s.filters.filter((f) => !(f.kind === 'categories' && f.column === set.column));
    s.setFilters(picked === null || chosen.length === set.entries.length ? rest : [...rest, { kind: 'categories', column: set.column!, allowed: chosen.map((e) => e.index) }]);
    const one = chosen.length === 1 && picked !== null ? chosen[0] : null;
    // Its rounds (CS2's sessions are "<match> #NN"): the first, as the replay plays one round at a time.
    const round = one ? d.sessionLabels.findIndex((l) => l.startsWith(`${one.id} #`)) : -1;
    if (one && matchesAreSessions(d, set)) s.patchTeam({ session: d.sessionLabels.indexOf(one.id) });
    else if (round >= 0) s.patchTeam({ session: round });
    // A round of another match must not stay the one played.
    else if (s.team.session >= 0) s.patchTeam({ session: -1 });
  } else if (set.via === 'session') {
    s.patchTeam({ session: picked === null || chosen.length !== 1 ? -1 : chosen[0].index });
  }
  const session = useStore.getState().team.session;
  const start = session >= 0 && d.sessionStart ? d.sessionStart[session] : Math.min(...chosen.map((e) => e.start));
  if (Number.isFinite(start)) s.seek(start);
  // Where they are, for the camera.
  const b = chosen.reduce<Bounds | null>(
    (acc, e) =>
      acc
        ? { minX: Math.min(acc.minX, e.bounds.minX), minY: Math.min(acc.minY, e.bounds.minY), minZ: Math.min(acc.minZ, e.bounds.minZ), maxX: Math.max(acc.maxX, e.bounds.maxX), maxY: Math.max(acc.maxY, e.bounds.maxY), maxZ: Math.max(acc.maxZ, e.bounds.maxZ) }
        : e.bounds,
    null,
  );
  return b && Number.isFinite(b.minX) ? { ...b, ...heightsOf(d, set, chosen) } : null;
}

/** The height span of the picked matches' rows in `d` itself (its heights may be newer than the set's). */
function heightsOf(d: Dataset, set: MatchSet, chosen: MatchEntry[]): Pick<Bounds, 'minY' | 'maxY'> | null {
  if (rowsOf(d) === d) return null;
  const ids = set.via === 'column' ? (d.attrs.find((x) => x.name === set.column)?.data as Uint32Array | undefined) : set.via === 'session' ? d.sessionId : undefined;
  if (!ids) return { minY: d.bounds.minY, maxY: d.bounds.maxY };
  const want = new Uint8Array(Math.max(0, ...chosen.map((e) => e.index)) + 1);
  for (const e of chosen) want[e.index] = 1;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < d.count; i++) {
    if (!want[ids[i]]) continue;
    const y = d.py[i];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return minY <= maxY ? { minY, maxY } : null;
}
