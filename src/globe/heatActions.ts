/**
 * The spots (heat) of the rows on the globe: their size, and the colour scale
 * worked out again, in slices between frames, when the size changes. The rows
 * themselves are read in `layerActions.ts` and its worker.
 */

import type { Dataset } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import { autoRadius, maxDensity, type HeatPoints } from './heat';
import { useGlobeStore } from './store';

/** Hands the frame back to the browser between slices. */
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

let scaleRun = 0;

/** Works out the colour scale for the heat's radius, then shows it. */
export async function rescale(): Promise<void> {
  const run = ++scaleRun;
  const h = useGlobeStore.getState().heat;
  if (!h) return;
  const max = await maxDensity(h.points, h.radius, pause);
  if (run !== scaleRun) return;
  const now = useGlobeStore.getState().heat;
  if (now && now.points === h.points && now.radius === h.radius) useGlobeStore.getState().patchHeat({ scale: max > 0 ? 1 / max : 0 });
}

/** Shows new points with a radius that suits them. */
export function showHeat(points: HeatPoints, visible = true): void {
  const radius = autoRadius(points);
  const old = useGlobeStore.getState().heat;
  useGlobeStore.getState().setHeat({ points, radius, auto: true, gain: old?.gain ?? 1, opacity: old?.opacity ?? 0.85, visible, scale: 0 });
  void rescale();
}

/** Flies over the middle of the points, from high enough to see them all (also the globe's F key). */
export function flyToPoints(points: HeatPoints): void {
  let s = 90;
  let n = -90;
  let w = 180;
  let e = -180;
  for (let i = 0; i < points.count; i++) {
    s = Math.min(s, points.lat[i]);
    n = Math.max(n, points.lat[i]);
    w = Math.min(w, points.lon[i]);
    e = Math.max(e, points.lon[i]);
  }
  const span = Math.max((n - s) * 111_320, (e - w) * 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  useGlobeStore.getState().flyTo((s + n) / 2, (w + e) / 2, Math.max(2_000, Math.min(20_000_000, span * 1.6)));
}

/** Sets the radius by hand (or back to automatic), and the scale follows. */
export function setRadius(radius: number | 'auto'): void {
  const h = useGlobeStore.getState().heat;
  if (!h) return;
  const r = radius === 'auto' ? autoRadius(h.points) : radius;
  useGlobeStore.getState().patchHeat({ radius: r, auto: radius === 'auto' });
  void rescale();
}

/** Opens a table, GeoJSON or raster file: its rows as spots or columns, in the worker (layerActions.ts). */
export { loadGlobeFile as loadHeatFile } from './layerActions';

/** Whether the loaded data can be put on the globe: it says where on the earth it is. */
export function datasetOnEarth(d: Dataset | null): boolean {
  return !!d && !!geoFrame(d);
}
