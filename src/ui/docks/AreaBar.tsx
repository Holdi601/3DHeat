/**
 * Drawing an area, step by step, said in a small bar at the top of the view:
 * click the corners, pull it up (or type its heights), use it. Any shape's
 * second step is the same. "Done" opens the area's card on the Analyse page.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { unitsPerMetreOf } from '../../data/worldUnits';
import { shapeHeights, wholeHeight, withHeights, type Volume } from '../../volumes/volume';
import { useVolumeStore } from '../../volumes/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { useAreaMaps } from '../panels/areaMaps';
import { useArea } from './AreaTag';
import { openPage } from './pages';
import './area.css';

export function AreaBar() {
  useLang();
  useAreaMaps();
  const drawing = useVolumeStore((s) => s.drawing);
  const volumes = useVolumeStore((s) => s.volumes);
  const { id, step } = useArea();
  // A shape finished, not given up: there is one more, and its heights are next.
  const was = useRef<number | null>(null);
  useEffect(() => {
    if (drawing) {
      was.current = useVolumeStore.getState().volumes.length;
      useArea.setState({ step: null });
      return;
    }
    const list = useVolumeStore.getState().volumes;
    if (was.current !== null && list.length > was.current) useArea.setState({ id: list.at(-1)!.id, step: 'height' });
    was.current = null;
  }, [drawing]);
  if (drawing) return <Corners polygon={drawing === 'polygon'} kind={drawing} />;
  const v = step === 'height' ? volumes.find((x) => x.id === id) : undefined;
  return v ? <Heights v={v} /> : null;
}

function Corners({ polygon, kind }: { polygon: boolean; kind: string }) {
  const engine = useEngine();
  const [n, setN] = useState(0);
  useAnimationFrame(() => {
    const now = engine?.volumeGestures.polygonPoints().length ?? 0;
    if (now !== n) setN(now);
  }, polygon && !!engine);
  const g = engine?.volumeGestures;
  return (
    <div className="area-steps" role="group" aria-label={t('docks.area.label')} data-testid="area-steps">
      <b>{t('docks.area.step', { n: 1 })}</b>
      <span>{polygon ? t(n === 0 ? 'docks.area.first' : n < 3 ? 'docks.area.more' : 'docks.area.close', { count: n }) : t(`volumes.hint.${kind}`)}</span>
      {polygon && n > 0 && (
        <button type="button" className="ghost" onClick={() => (g?.backOne(), engine?.invalidate(2))}>
          {t('docks.area.back')}
        </button>
      )}
      {polygon && (
        <button type="button" disabled={n < 3} data-testid="area-close" onClick={() => (g?.close(), engine?.invalidate(2))}>
          {t('docks.area.closeIt')}
        </button>
      )}
      <button type="button" className="ghost" onClick={() => (g?.cancel(), useVolumeStore.getState().cancelDraw())}>
        {t('docks.area.cancel')}
      </button>
    </div>
  );
}

function Heights({ v }: { v: Volume }) {
  const k = useStore((s) => (s.dataset ? unitsPerMetreOf(s.dataset) : 1));
  const bounds = useStore((s) => s.dataset?.bounds ?? null);
  const [floor, ceil] = shapeHeights(v.shape);
  const set = (f: number, c: number) => useVolumeStore.getState().update(v.id, { shape: withHeights(v.shape, f, c) });
  const field = (label: string, value: number, on: (x: number) => void, id: string) => (
    <label>
      {label}
      <input
        type="number"
        step="any"
        // Shown anew when a handle is dragged; typed freely meanwhile.
        key={value}
        defaultValue={Number((value / k).toFixed(1))}
        data-testid={id}
        onBlur={(e) => {
          const x = Number(e.target.value) * k;
          if (e.target.value !== '' && Number.isFinite(x) && Math.abs(x - value) > 0.051 * k) on(x);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      m
    </label>
  );
  const done = () => {
    useArea.setState({ step: null });
    useVolumeStore.getState().select(v.id);
    openPage('analyse');
  };
  return (
    <div className="area-steps" role="group" aria-label={t('docks.area.label')} data-testid="area-steps">
      <b>{t('docks.area.step', { n: 2 })}</b>
      <span>{t('docks.area.pull')}</span>
      {field(t('volumes.edit.floor'), floor, (x) => set(x, ceil), 'area-floor')}
      {field(t('volumes.edit.ceil'), ceil, (x) => set(floor, x), 'area-ceil')}
      <button type="button" title={t('docks.area.wholeTitle')} data-testid="area-whole" onClick={() => set(...wholeHeight(bounds, floor, ceil))}>
        {t('docks.area.whole')}
      </button>
      <button type="button" className="primary" data-testid="area-done" onClick={done}>
        {t('docks.area.done')}
      </button>
    </div>
  );
}
