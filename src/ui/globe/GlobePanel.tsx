import { useRef, useState } from 'react';
import { num, t, useLang } from '../../i18n';
import { parseCoordinate } from '../../globe/coords';
import { datasetOnEarth, heatFromDataset, loadHeatFile, rescale, setRadius } from '../../globe/heatActions';
import { useGlobeStore, type GlobeDetail, type GlobeLook } from '../../globe/store';
import { useStore } from '../../state/store';
import { Check, Section, Segmented, Slider } from '../controls';

/**
 * The globe tab's side panel: go to a place, how the ground is drawn, and the
 * heat of a file of coordinates or of the loaded data (docs/globe.md).
 */
export function GlobePanel() {
  useLang();
  return (
    <>
      <GoTo />
      <Section title={t('globe.look.title')} defaultOpen>
        <LookControls />
      </Section>
      <Section title={t('globe.heat.title')} defaultOpen>
        <HeatControls />
      </Section>
      <Section title={t('globe.about.title')}>
        <p className="hint">{t('globe.about.text')}</p>
        <p className="hint">{t('globe.about.keys')}</p>
      </Section>
    </>
  );
}

/** A range that shows about as much as the typed place pins down. */
const rangeFor = (precision: number) => Math.max(1500, Math.min(400_000, precision * 15));

function GoTo() {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const go = () => {
    const c = parseCoordinate(text);
    if (!c) {
      setBad(true);
      return;
    }
    setBad(false);
    useGlobeStore.getState().flyTo(c.lat, c.lon, rangeFor(c.precision || 100));
  };
  return (
    <Section title={t('globe.goto.title')} defaultOpen>
      <form
        className="globe-goto"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <input
          type="text"
          value={text}
          spellCheck={false}
          placeholder={t('globe.goto.placeholder')}
          aria-label={t('globe.goto.title')}
          aria-invalid={bad}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
        />
        <button type="submit">{t('globe.goto.go')}</button>
      </form>
      {bad ? <p className="hint bad">{t('globe.goto.unreadable')}</p> : <p className="hint">{t('globe.goto.hint')}</p>}
      <button type="button" onClick={() => useGlobeStore.getState().flyTo(30, 10, 18_000_000)}>
        {t('globe.goto.earth')}
      </button>
    </Section>
  );
}

function LookControls() {
  const look = useGlobeStore((s) => s.look);
  const imagery = useGlobeStore((s) => s.imagery);
  const detail = useGlobeStore((s) => s.detail);
  const looks: Array<{ value: GlobeLook; label: string; title: string }> = [
    { value: 'map', label: t('globe.look.map'), title: t('globe.look.mapTitle') },
    { value: 'buildings', label: t('globe.look.buildings'), title: t('globe.look.buildingsTitle') },
    { value: 'terrain', label: t('globe.look.terrain'), title: t('globe.look.terrainTitle') },
  ];
  const details: Array<{ value: GlobeDetail; label: string }> = [
    { value: 'low', label: t('globe.detail.low') },
    { value: 'normal', label: t('globe.detail.normal') },
    { value: 'high', label: t('globe.detail.high') },
  ];
  return (
    <>
      <Segmented value={look} options={looks} onChange={(v) => useGlobeStore.getState().setLook(v)} />
      <Check label={t('globe.look.imagery')} title={t('globe.look.imageryTitle')} checked={imagery} onChange={(v) => useGlobeStore.getState().setImagery(v)} />
      <div className="field">
        <div className="label">
          <span>{t('globe.detail.title')}</span>
        </div>
        <Segmented value={detail} options={details} onChange={(v) => useGlobeStore.getState().setDetail(v)} />
      </div>
    </>
  );
}

const metres = (m: number) => (m >= 1000 ? `${num(m / 1000, m >= 10_000 ? 0 : 1)} km` : `${num(m)} m`);

function HeatControls() {
  const heat = useGlobeStore((s) => s.heat);
  const busy = useGlobeStore((s) => s.heatBusy);
  const error = useGlobeStore((s) => s.heatError);
  const dataset = useStore((s) => s.dataset);
  const file = useRef<HTMLInputElement>(null);
  const placed = datasetOnEarth(dataset);
  return (
    <>
      <p className="hint">{t('globe.heat.hint')}</p>
      <div className="row">
        <button type="button" disabled={!!busy} onClick={() => file.current?.click()}>
          {t('globe.heat.openFile')}
        </button>
        <button type="button" disabled={!!busy || !placed} title={placed ? undefined : t('globe.heat.dataNotPlaced')} onClick={() => dataset && void heatFromDataset(dataset)}>
          {t('globe.heat.fromData')}
        </button>
      </div>
      <input
        ref={file}
        type="file"
        accept=".csv,.tsv,.txt,.json,.geojson,text/csv,application/json,application/geo+json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void loadHeatFile(f);
        }}
      />
      {busy && <p className="hint">{busy}</p>}
      {error && <p className="hint bad">{error}</p>}
      {heat && (
        <>
          <p className="hint">
            {t('globe.heat.counts', { points: num(heat.points.count), rows: num(heat.points.rows), name: heat.points.name })}
            {heat.points.skipped > 0 && ` ${t('globe.heat.skipped', { n: num(heat.points.skipped) })}`}
          </p>
          <Check label={t('globe.heat.show')} checked={heat.visible} onChange={(v) => useGlobeStore.getState().patchHeat({ visible: v })} />
          <Slider
            label={t('globe.heat.radius')}
            hint={t('globe.heat.radiusHint')}
            value={heat.radius}
            min={2}
            max={500_000}
            logarithmic
            format={metres}
            onChange={(v) => setRadius(v)}
          />
          {!heat.auto && (
            <button type="button" onClick={() => setRadius('auto')}>
              {t('globe.heat.radiusAuto')}
            </button>
          )}
          <Slider label={t('globe.heat.strength')} value={heat.gain} min={0.1} max={20} logarithmic format={(v) => `${num(v, 1)}×`} onChange={(v) => useGlobeStore.getState().patchHeat({ gain: v })} />
          <Slider label={t('globe.heat.opacity')} value={heat.opacity} min={0} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => useGlobeStore.getState().patchHeat({ opacity: v })} />
          {heat.scale === 0 && <p className="hint">{t('globe.heat.scaling')}</p>}
          <button
            type="button"
            onClick={() => {
              useGlobeStore.getState().setHeat(null);
              void rescale();
            }}
          >
            {t('globe.heat.remove')}
          </button>
        </>
      )}
    </>
  );
}
