/** The rail's Follow: the picked unit, else the first person there now; once more lets go. */

import type { Engine } from '../../render/engine';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { personAt, unitsReady } from '../replay/units';
import { forgetEyeLevel } from './eyeLevel';

/** False when nobody is there to follow (or the units are still being worked out). */
export function followSomeone(engine: Engine | null): boolean {
  const r = useReplayStore.getState();
  if (r.follow !== null) return r.stopFollow(), true;
  const d = useStore.getState().dataset;
  const index = d && unitsReady(d);
  if (!engine || !index) return false;
  const now = engine.live.playhead;
  const picked = r.selected ? index.byKey.get(r.selected) : undefined;
  // Players before AI; a shell in flight is nobody.
  const players = index.units.filter((u) => u.kind === 'player');
  for (const u of [...(picked ? [picked] : []), ...players, ...index.units.filter((u) => u.kind === 'ai')]) {
    const person = personAt(u, now);
    if (person < 0) continue;
    forgetEyeLevel();
    r.toggleFollow(person, u.key);
    return true;
  }
  return false;
}
