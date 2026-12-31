/**
 * Whether `Esc` belongs to something in hand in the view: a marking tool or a
 * mark half made, an area being drawn, a line on the globe, a move on the
 * tactics board. It is put down before a window beside the view closes.
 */

import { currentDraft } from '../../marks/draft';
import { useMarks } from '../../session/marks';
import { useGlobeLayers } from '../../globe/layerStore';
import { useGlobePins } from '../../globe/pins';
import { useMoveMap } from '../../tactics/movemap/store';
import { usePlanStore } from '../../state/planStore';
import { useRaceStore } from '../../state/raceStore';
import { useVolumeStore } from '../../volumes/store';

export function toolInHand(): boolean {
  if (useMarks.getState().tool !== 'off' || currentDraft()) return true;
  if (useVolumeStore.getState().drawing) return true;
  const tab = useRaceStore.getState().tab;
  if (tab === 'globe') return !!useGlobeLayers.getState().drawing || useGlobePins.getState().placing;
  if (tab !== 'plan') return false;
  const b = usePlanStore.getState();
  return useMoveMap.getState().picking || !!(b.aiming || b.taskPicker || b.taskDraft || b.dragBase || b.draft || b.measure || b.moving);
}
