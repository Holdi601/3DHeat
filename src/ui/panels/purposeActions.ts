/**
 * What choosing a purpose does (`data/purpose.ts`): a hit purpose hands the
 * picked files to its analysis in the Vehicles tab; a switch from what is on
 * screen to another purpose lets go of what is loaded first (the rows, or the
 * hits) and loads the same files again for the new one, so memory holds only
 * what the view needs.
 */

import { isHitPurpose, type PurposeId } from '../../data/purpose';
import type { PickedFile } from '../../data/filePick';
import { usePurpose } from '../../state/purpose';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { handPicked } from '../../session/dataRefs';
import { hitFilesOf, loadedHitFiles, loadHits, releaseHits, useHitMass } from '../../vehicle/mass/client';
import { loadedPersonFiles, loadPersonHits, personFilesOf, releasePersonHits, usePersonHits } from '../../person/client';
import { showLoadGroup } from './OpenData';

/** The files to the analysis a hit purpose names, shown in the Vehicles tab. */
export async function openHitPurpose(id: PurposeId, files: readonly File[]): Promise<void> {
  usePurpose.getState().set({ chosen: id });
  useRaceStore.getState().setTab('vehicle');
  if (id === 'vehicleHits') {
    if (usePersonHits.getState().active) releasePersonHits();
    await loadHits(hitFilesOf(files));
  } else if (id === 'personHits') {
    if (useHitMass.getState().active) releaseHits();
    loadPersonHits(personFilesOf(files));
  }
}

/** The files of what is on screen now: the hit analysis's when it shows, else the pick the rows came from. */
export function filesOnScreen(rowsPick: readonly PickedFile[]): PickedFile[] {
  const hits = useHitMass.getState().active ? loadedHitFiles() : usePersonHits.getState().active ? loadedPersonFiles() : [];
  if (hits.length) return hits.map((file) => ({ file, relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
  return [...rowsPick];
}

/**
 * From what is on screen to `id`, the same files: what is loaded is let go first (its memory is
 * the new view's), then the files load for `id` - a hit purpose in its analysis, a row purpose
 * through the Source panel, which loads them at once (handed over to load).
 */
export async function switchPurpose(id: PurposeId, files: readonly PickedFile[]): Promise<void> {
  if (!files.length) return;
  if (isHitPurpose(id)) {
    if (useStore.getState().dataset) useStore.getState().setDataset(null);
    await openHitPurpose(id, files.map((p) => p.file));
    return;
  }
  if (useHitMass.getState().active) releaseHits();
  if (usePersonHits.getState().active) releasePersonHits();
  if (useStore.getState().dataset) useStore.getState().setDataset(null);
  usePurpose.getState().set({ chosen: id });
  showLoadGroup();
  handPicked([...files], true);
}
