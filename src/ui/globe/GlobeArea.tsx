import { num, t, useLang } from '../../i18n';
import { bandOfPicked, clearArea, compareShapes, endDrawing, setBand, startDrawing } from '../../globe/layerActions';
import { useGlobeLayers, type Compare } from '../../globe/layerStore';
import { Check, Segmented, Slider } from '../controls';

/** What part of the earth is counted on the World map, and countries compared at their true size. */

export function degrees(v: number): string {
  return t(v < 0 ? 'globe.area.south' : 'globe.area.north', { n: num(Math.abs(v), 1) });
}

export function GlobeAreaControls() {
  useLang();
  const lat = useGlobeLayers((s) => s.lat);
  const lon = useGlobeLayers((s) => s.lon);
  const ring = useGlobeLayers((s) => s.ring);
  const drawing = useGlobeLayers((s) => s.drawing);
  const picked = useGlobeLayers((s) => s.picked.length);
  const { set } = useGlobeLayers.getState();
  return (
    <>
      <Check label={t('globe.area.band')} title={t('globe.area.bandTitle')} checked={!!lat} onChange={(on) => setBand(on ? [40, 50] : null)} />
      {lat && (
        <>
          <Slider label={t('globe.area.to')} value={lat[1]} min={-90} max={90} step={0.1} format={degrees} onChange={(v) => setBand([Math.min(lat[0], v), v])} />
          <Slider label={t('globe.area.from')} value={lat[0]} min={-90} max={90} step={0.1} format={degrees} onChange={(v) => setBand([v, Math.max(lat[1], v)])} />
        </>
      )}
      {picked > 0 && (
        <button type="button" title={t('globe.area.sameTitle')} data-usage="globe:sameLatitude" onClick={bandOfPicked}>
          {t('globe.area.same')}
        </button>
      )}
      <Check label={t('globe.area.meridians')} title={t('globe.area.meridiansTitle')} checked={!!lon} onChange={(on) => set({ lon: on ? [-10, 40] : null })} />
      {lon && (
        <>
          <Slider label={t('globe.area.west')} value={lon[0]} min={-180} max={180} step={0.1} format={(v) => t(v < 0 ? 'globe.area.wests' : 'globe.area.easts', { n: num(Math.abs(v), 1) })} onChange={(v) => set({ lon: [v, lon[1] < v ? lon[1] + 360 : lon[1] - v >= 360 ? lon[1] - 360 : lon[1]] })} />
          <Slider
            label={t('globe.area.east')}
            value={lon[1] > 180 ? lon[1] - 360 : lon[1]}
            min={-180}
            max={180}
            step={0.1}
            format={(v) => t(v < 0 ? 'globe.area.wests' : 'globe.area.easts', { n: num(Math.abs(v), 1) })}
            onChange={(v) => set({ lon: [lon[0], v < lon[0] ? v + 360 : v] })}
          />
        </>
      )}
      {drawing ? (
        <>
          <p className="hint">{t('globe.area.drawing')}</p>
          <div className="row globe-buttons">
            <button type="button" disabled={drawing.length < 6} data-usage="globe:drawDone" onClick={() => endDrawing(true)}>
              {t('globe.area.done')}
            </button>
            <button type="button" data-usage="globe:drawCancel" onClick={() => endDrawing(false)}>
              {t('globe.area.cancel')}
            </button>
          </div>
        </>
      ) : (
        <button type="button" data-usage="globe:draw" onClick={startDrawing}>
          {t(ring ? 'globe.area.drawAgain' : 'globe.area.draw')}
        </button>
      )}
      {(lat || lon || ring) && (
        <button type="button" data-usage="globe:areaAll" onClick={clearArea}>
          {t('globe.total.clear')}
        </button>
      )}
    </>
  );
}

/** A picked country's shape laid elsewhere: how large is it really? */
export function GlobeCompareControls() {
  useLang();
  const picked = useGlobeLayers((s) => s.picked.length);
  const c = useGlobeLayers((s) => s.compare);
  if (!picked) return <p className="hint">{t('globe.compare.hint')}</p>;
  const modes: Array<{ value: Compare['mode'] | 'off'; label: string; title: string }> = [
    { value: 'off', label: t('globe.compare.off'), title: t('globe.compare.offTitle') },
    { value: 'lat', label: t('globe.compare.lat'), title: t('globe.compare.latTitle') },
    { value: 'free', label: t('globe.compare.free'), title: t('globe.compare.freeTitle') },
    { value: 'view', label: t('globe.compare.view'), title: t('globe.compare.viewTitle') },
  ];
  return (
    <>
      <Segmented value={c?.mode ?? 'off'} options={modes} onChange={(m) => compareShapes(m === 'off' ? null : m)} />
      {c && <p className="hint">{t(c.mode === 'view' ? 'globe.compare.turn' : 'globe.compare.drag')}</p>}
    </>
  );
}
