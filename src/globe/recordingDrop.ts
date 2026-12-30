/**
 * Files dropped on the World map: a table, a grid or shapes are shown on it at
 * once; anything else is a recording, which is read where every recording is
 * (the Source panel, on the Heatmap) and then shown on the globe.
 */

import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';

const GLOBE_FILE = /\.(h3dday|a[a-e]|tar|csv|tsv|txt|json|geojson|tiff?|asc|grd)$/i;

export const isGlobeFile = (name: string): boolean => GLOBE_FILE.test(name);

/** Comes back to the World map once other data is loaded; not when the user goes elsewhere meanwhile. */
export function returnWhenLoaded(ms = 15 * 60_000): void {
  const before = useStore.getState().dataset;
  const stop = () => {
    clearTimeout(late);
    data();
    tab();
  };
  const late = setTimeout(stop, ms);
  const data = useStore.subscribe((s) => {
    if (!s.dataset || s.dataset === before || s.load.active) return;
    stop();
    if (useRaceStore.getState().tab === 'heat') useRaceStore.getState().setTab('globe');
  });
  const tab = useRaceStore.subscribe((s) => {
    if (s.tab !== 'heat') stop();
  });
}
