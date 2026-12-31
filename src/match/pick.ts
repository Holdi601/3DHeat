/**
 * Picking matches of the loaded data (`matches.ts`): through the filters for a column (several at once), through the
 * played session for sessions (one, or all). Apart from `matches.ts`, which the workers read too.
 */

import { rowsOf } from '../state/lineage';
import { useStore } from '../state/store';
import type { Bounds, Dataset } from '../state/types';
import { matchesAreSessions, matchesOf, type MatchEntry, type MatchSet } from './matches';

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
