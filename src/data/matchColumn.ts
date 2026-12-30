/** Which column tells the matches of a load apart, whatever the game. */

import type { Dataset } from '../state/types';
import { SOURCE_COLUMN } from './builder';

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
export function sessionsAreMatches(d: Dataset): boolean {
  return !!d.sessionId && d.sessionLabels.length > 0 && /^match(_?id)?$/i.test(d.roleColumns?.session?.trim() ?? '') && !d.attrs.some((a) => /^match(_?id)?$/i.test(a.name) && a.kind === 'category');
}
