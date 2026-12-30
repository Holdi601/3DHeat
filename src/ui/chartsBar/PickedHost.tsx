/** Follows what is picked in the view - the unit followed or on the card, else the moment of the heat clicked - as one row, for the charts (`link.ts`). */

import { useEffect } from 'react';
import { useInspectStore } from '../../state/inspectStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useLit } from '../../state/litStore';
import { rowsOf } from '../../state/lineage';
import { useEngine } from '../EngineContext';
import { rowAtTime } from '../replay/kindFields';
import { personAt, unitsSteps } from '../replay/units';
import { useSoon } from '../useSoon';
import { usePicked } from './link';

export function PickedHost() {
  const engine = useEngine();
  const ds = useStore((s) => s.dataset);
  const match = useStore((s) => s.mode === 'team');
  const follow = useReplayStore((s) => s.follow);
  const selected = useReplayStore((s) => s.selected);
  const pick = useInspectStore((s) => s.pick);
  const unit = useSoon(unitsSteps, match && selected && ds ? rowsOf(ds) : null)?.byKey.get(selected ?? '');
  useEffect(() => {
    let row = -1;
    if (ds && match) {
      const now = engine?.live.playhead ?? useStore.getState().timeline.playhead;
      const person = follow ?? (unit ? personAt(unit, now) : -1);
      if (person >= 0) row = rowAtTime(ds, person, now);
    } else if (ds && pick?.kind === 'data' && pick.dataset === ds) row = pick.row ?? -1;
    usePicked.setState({ row, ds });
  }, [engine, ds, match, follow, unit, pick]);
  // What was lit was of the data that went.
  useEffect(() => () => useLit.setState({ lit: null }), [ds]);
  return null;
}
