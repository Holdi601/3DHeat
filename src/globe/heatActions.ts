/**
 * Filling the globe's heat: from a file of coordinates, or from the loaded
 * data when it is placed on the earth. All of it in slices between frames,
 * and the colour scale worked out again (in slices too) when the radius
 * changes.
 */

import type { Dataset } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import { t } from '../i18n';
import { autoRadius, maxDensity, parseHeatText, PointSink, type HeatPoints } from './heat';
import { useGlobeStore } from './store';

/** Hands the frame back to the browser between slices. */
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

/** Rows of the loaded data read between pauses. */
const ROWS_PER_SLICE = 200_000;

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

/** Shows new points with a radius that suits them, and flies over them. */
export function showPoints(points: HeatPoints): void {
  const radius = autoRadius(points);
  const old = useGlobeStore.getState().heat;
  useGlobeStore.getState().setHeat({ points, radius, auto: true, gain: old?.gain ?? 1, opacity: old?.opacity ?? 0.85, visible: true, scale: 0 });
  void rescale();
  flyToPoints(points);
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

/** Reads a table or GeoJSON file of coordinates into the heat. */
export async function loadHeatFile(file: File): Promise<void> {
  const st = useGlobeStore.getState();
  st.setHeatBusy(t('globe.heat.reading', { name: file.name }));
  try {
    const text = await file.text();
    const r = await parseHeatText(text, file.name, pause);
    if (!r.points) {
      st.setHeatBusy(null, t(`globe.heat.error.${r.error}`));
      return;
    }
    st.setHeatBusy(null);
    showPoints(r.points);
  } catch (err) {
    st.setHeatBusy(null, err instanceof Error ? err.message : String(err));
  }
}

/** Whether the loaded data can be put on the globe: it says where on the earth it is. */
export function datasetOnEarth(d: Dataset | null): boolean {
  return !!d && !!geoFrame(d);
}

/** The loaded data's rows as heat: each row's place through its geographic reference. */
export async function heatFromDataset(d: Dataset): Promise<void> {
  const frame = geoFrame(d);
  const st = useGlobeStore.getState();
  if (!frame) {
    st.setHeatBusy(null, t('globe.heat.error.notPlaced'));
    return;
  }
  st.setHeatBusy(t('globe.heat.readingData', { name: d.name }));
  const sink = new PointSink();
  for (let r = 0; r < d.count; r++) {
    if (r && r % ROWS_PER_SLICE === 0) await pause();
    const [lat, lon, h] = frame.latLon(d.px[r], d.py[r], d.pz[r]);
    sink.add(lat, lon, h, 1);
  }
  st.setHeatBusy(null);
  const points = sink.done(d.name);
  if (!points.count) {
    st.setHeatBusy(null, t('globe.heat.error.noRows'));
    return;
  }
  showPoints(points);
}
