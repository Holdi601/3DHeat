import { deadAt, deathsSoon } from '../../data/deaths';
import { matchOfRow, matchOfSession } from '../../data/matchRows';
import { rowsOf } from '../../state/lineage';
import type { Dataset } from '../../state/types';
import { rowAtTime } from '../replay/kindFields';
import { personAt, type Unit } from '../replay/units';

/**
 * Who the unit card asks the influences of: the person the unit is now, in the session (round, match) its row now is
 * in, since rounds and matches loaded together share the person and one clock. `shown`: the session the view shows, -1
 * all of them. Nobody while it is dead or not there.
 */
export function influenceUnit(dataset: Dataset | null, unit: Pick<Unit, 'persons' | 'spans' | 'shown'> | null, now: number, shown = -1): { dataset: Dataset | null; person: number; session: number } {
  const nobody = { dataset: null, person: -1, session: -1 };
  if (!dataset || !unit) return nobody;
  const p = personAt(unit, now);
  const row = p >= 0 ? rowAtTime(dataset, p, now, matchOfSession(dataset, shown)) : -1;
  if (row < 0) return nobody;
  const deaths = deathsSoon(dataset);
  if (deaths && deadAt(deaths, p, now, matchOfRow(dataset, row))) return nobody;
  return { dataset: rowsOf(dataset), person: p, session: dataset.sessionId ? dataset.sessionId[row] : -1 };
}
