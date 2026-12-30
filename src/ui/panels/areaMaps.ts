/** The areas follow the map: once a load's map is known (`autoLevel.tsx`), the areas kept for it come, and what is drawn is kept for it. */

import { useEffect } from 'react';
import { useStore } from '../../state/store';
import { areaMapKey, datasetKey, useVolumeStore } from '../../volumes/store';
import { useAutoLevel } from './autoLevel';

type Wanted = { game: string | null; map: string | null } | null;

/** Whose map was said last: data that came without saying one never takes the map of the data before it. */
let said: { wanted: Wanted; data: string } | null = null;

/** The map of the data on screen, or null while (or where) nothing says it. */
export function mapOfData(wanted: Wanted, reading: boolean, data: string | null, before: typeof said): { wanted: Wanted; data: string } | null {
  if (!data || reading || !wanted?.map) return null;
  return before && before.wanted === wanted && before.data !== data ? null : { wanted, data };
}

function look(): void {
  const { wanted, reading } = useAutoLevel.getState();
  const ds = useStore.getState().dataset;
  const now = mapOfData(wanted, !!reading, ds ? datasetKey(ds) : null, said);
  if (!now) return;
  said = now;
  useVolumeStore.getState().forMap(areaMapKey(now.wanted!.game, now.wanted!.map!));
}

export function useAreaMaps(): void {
  useEffect(() => {
    look();
    const a = useStore.subscribe((s, p) => s.dataset !== p.dataset && look());
    const b = useAutoLevel.subscribe((s, p) => (s.wanted !== p.wanted || s.reading !== p.reading) && look());
    return () => {
      a();
      b();
    };
  }, []);
}
