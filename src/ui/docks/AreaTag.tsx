/** The tag on the piece of ground marked with the rail's Area tool: how big it is, and an X to take it away. It follows the ground, never drawn again per frame. */

import { useMemo, useRef } from 'react';
import { create } from 'zustand';
import { t, useLang } from '../../i18n';
import { nativeLabels } from '../../render/native/labels/layer';
import { useStore } from '../../state/store';
import { lengthArg } from '../../state/unitsStore';
import { unitsPerMetreOf } from '../../data/worldUnits';
import { polygonCentroid, type Volume } from '../../volumes/volume';
import { useVolumeStore } from '../../volumes/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { Icon } from '../shell/Icon';

/** The area last closed with the rail's tool: the one with the tag. */
export const useArea = create<{ id: string | null; /** Its heights are being set (AreaBar.tsx). */ step: 'height' | null }>(() => ({ id: null, step: null }));

/** The widest side of the marked ground and the one across it, in the data's units, and where its tag stands. */
export function areaSize(v: Pick<Volume, 'shape'>): { long: number; short: number; at: [number, number, number] } | null {
  const s = v.shape;
  if (s.kind !== 'prism' || s.points.length < 3) return null;
  let best = { area: Infinity, a: 0, b: 0 };
  // The smallest rectangle round it lies along one of its sides.
  for (let i = 0; i < s.points.length; i++) {
    const p = s.points[i];
    const q = s.points[(i + 1) % s.points.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!l) continue;
    const [x, z] = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
    const along = s.points.map((r) => r[0] * x + r[1] * z);
    const across = s.points.map((r) => r[1] * x - r[0] * z);
    const a = Math.max(...along) - Math.min(...along);
    const b = Math.max(...across) - Math.min(...across);
    if (a * b < best.area) best = { area: a * b, a, b };
  }
  if (!Number.isFinite(best.area)) return null;
  const c = polygonCentroid(s.points);
  return { long: Math.max(best.a, best.b), short: Math.min(best.a, best.b), at: [c[0], s.floor, c[1]] };
}

export function AreaTag() {
  useLang();
  const engine = useEngine();
  const volumes = useVolumeStore((s) => s.volumes);
  const mine = useArea((s) => s.id);
  const k = useStore((s) => (s.dataset ? unitsPerMetreOf(s.dataset) : 1));
  const v = volumes.find((x) => x.id === mine);
  const size = useMemo(() => (v ? areaSize(v) : null), [v]);
  const el = useRef<HTMLDivElement>(null);
  useAnimationFrame(() => {
    const e = el.current;
    if (!engine || !size || !e) return;
    const p = engine.project(...size.at);
    const [w, h] = engine.viewSize();
    const there = !!p && p.x > 0 && p.y > 0 && p.x < w && p.y < h;
    if (e.hidden === there) e.hidden = !there;
    if (p && there) {
      e.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
      nativeLabels.anchor(e, ...size.at);
    }
  }, !!engine && !!size);
  if (!v || !size) return null;
  return (
    <div className="area-tag" ref={el} hidden data-testid="area-tag">
      <span>{t('docks.rail.areaTag', { long: lengthArg(size.long / k), short: lengthArg(size.short / k) })}</span>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.rail.areaGone')} title={t('docks.rail.areaGone')} data-usage="tool:areaRemove" onClick={() => useVolumeStore.getState().remove(v.id)}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}
