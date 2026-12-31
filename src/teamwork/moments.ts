/** The team debrief's moments for the docks' event jump (`ui/docks/jump.ts`): apart from the debrief, so the docks load none of it. */

import { create } from 'zustand';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';

export interface TeamMoments {
  /** Whose rows (`rowsOf`). */
  of: Dataset;
  /** Ascending, with the row and session of each. */
  times: Float64Array;
  rows: Int32Array;
  sessions: Int32Array;
}

export const useTeamMoments = create<{ moments: TeamMoments | null }>(() => ({ moments: null }));

const NONE = { times: new Float64Array(0), rows: new Int32Array(0) };
let kept: { m: TeamMoments; session: number; out: { times: Float64Array; rows: Int32Array } } | null = null;

/** Those in the match or round played (`session` below 0: all). */
export function momentsIn(m: TeamMoments | null, d: Dataset, session: number): { times: Float64Array; rows: Int32Array } {
  if (!m || m.of !== rowsOf(d)) return NONE;
  if (kept?.m === m && kept.session === session) return kept.out;
  const at = [...m.times.keys()].filter((i) => session < 0 || m.sessions[i] < 0 || m.sessions[i] === session);
  kept = { m, session, out: { times: Float64Array.from(at, (i) => m.times[i]), rows: Int32Array.from(at, (i) => m.rows[i]) } };
  return kept.out;
}
