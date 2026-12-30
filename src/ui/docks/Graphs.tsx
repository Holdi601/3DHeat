/**
 * Whose speed, height and engine over time the Charts bar shows first on Match
 * (ui/chartsBar): the followed vehicle, ship or aircraft. Of somebody on foot
 * there is nothing worth a curve.
 */

import { useMemo } from 'react';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useRowsDataset } from '../replay/hooks';
import { domainOf } from '../replay/kindFields';

/** The track the graphs are of; null for nobody followed, and for somebody on foot. */
export function useGraphed(): number | null {
  const d = useRowsDataset();
  const person = useReplayStore((s) => s.follow);
  const team = useStore((s) => s.mode === 'team');
  return useMemo(() => (d && d.time && team && person !== null && domainOf(d, person) !== 'person' ? person : null), [d, team, person]);
}
