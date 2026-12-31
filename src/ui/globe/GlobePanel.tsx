import { useState } from 'react';
import { t, useLang } from '../../i18n';
import { parseCoordinate } from '../../globe/coords';
import { useGlobeLayers } from '../../globe/layerStore';
import { useGlobeStore, type GlobeDetail, type GlobeLook } from '../../globe/store';
import { Check, Section, Segmented } from '../controls';
import { GlobeAreaControls, GlobeCompareControls } from './GlobeArea';
import { GlobeBaseControls, GlobeCountryControls } from './GlobeCountries';
import { GlobeDays, GlobeGridLook, GlobePathFilter, GlobePathLook } from './GlobeTraffic';
import { RecordingControls } from './GlobeRecording';
import { GlobeStoryControls } from './GlobeStory';
import { GlobeValueControls } from './GlobeValues';
import { GlobeColumnControls, GlobeDataSource, GlobeSpotControls } from './GlobeData';
import { GlobePlaces } from './GlobePlaces';
import { GlobePinList } from './GlobePins';

/**
 * The globe tab's side panel: go to a place, the rows of a file or of the
 * loaded data as spots or columns, countries, and how the ground is drawn
 * (docs/globe.md). Its parts are components of their own, for any layout.
 */
export function GlobePanel() {
  useLang();
  const paths = useGlobeLayers((s) => !!s.tracks);
  const days = useGlobeLayers((s) => !!s.days);
  return (
    <>
      <GoTo />
      <Section title={t('globe.units.title')} defaultOpen>
        <RecordingControls />
      </Section>
      <Section title={t('globe.data.title')} defaultOpen>
        <DataControls />
      </Section>
      {days && (
        <Section title={t('globe.days.title')} defaultOpen>
          <GlobeDays />
        </Section>
      )}
      {paths && (
        <Section title={t('globe.paths.filterTitle')} defaultOpen>
          <GlobePathFilter />
        </Section>
      )}
      <GlobePlaces />
      <GlobePinList />
      <Section title={t('globe.countries.title')} defaultOpen>
        <GlobeCountryControls />
      </Section>
      <Section title={t('globe.area.title')} defaultOpen>
        <GlobeAreaControls />
      </Section>
      <Section title={t('globe.compare.title')} defaultOpen>
        <GlobeCompareControls />
      </Section>
      <Section title={t('globe.values.title')} defaultOpen>
        <GlobeValueControls />
      </Section>
      <Section title={t('globe.story.name')} defaultOpen>
        <GlobeStoryControls />
      </Section>
      <Section title={t('globe.look.title')} defaultOpen>
        <LookControls />
        <GlobeBaseControls />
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

function DataControls() {
  const data = useGlobeLayers((s) => !!s.data);
  const mode = useGlobeLayers((s) => s.mode);
  return (
    <div className="globe-panel">
      <GlobeDataSource />
      {data && mode === 'columns' && <GlobeColumnControls />}
      {data && mode === 'spots' && <GlobeSpotControls />}
      {mode === 'paths' && <GlobePathLook />}
      {mode === 'paths' && <GlobeGridLook />}
    </div>
  );
}
