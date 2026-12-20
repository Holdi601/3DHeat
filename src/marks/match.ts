/**
 * Which match a mark belongs to: the data's fingerprint (`notes/anchors.ts`,
 * the same for everyone with the same file, renamed or not) and the match on
 * show in it. Marks of another match are kept and hidden; with no data loaded
 * (a level alone, the race and vehicle tabs) the key is blank and marks
 * without a match show.
 */

import { dataKey } from '../notes/anchors';
import { useStore } from '../state/store';

export function markMatchKey(): string {
  const s = useStore.getState();
  const d = s.dataset;
  if (!d) return '';
  const session = s.team.session;
  return session >= 0 ? `${dataKey(d)}#${session}` : dataKey(d);
}
