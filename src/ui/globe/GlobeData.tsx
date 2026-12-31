import { useRef } from 'react';
import { int, num, t, useLang } from '../../i18n';
import type { Measure, MeasureKind } from '../../globe/data';
import { cellSize } from '../../globe/cells';
import type { ColumnShape } from '../../globe/columnsGl';
import { finestFor } from '../../globe/columnsView';
import { datasetOnEarth, setRadius } from '../../globe/heatActions';
import { clearGlobeData, dataFromDataset, loadGlobeFiles, loadPeople, setMode } from '../../globe/layerActions';
import { useGlobeLayers } from '../../globe/layerStore';
import { RAMP_IDS, rampCss, type RampId } from '../../globe/ramps';
import { useGlobeStore } from '../../globe/store';
import { useStore } from '../../state/store';
import { useUnits } from '../../state/unitsStore';
import { formatDistance } from '../../units/format';
import { Segmented, Slider } from '../controls';
import { GlobePathNote } from './GlobeTraffic';

/**
 * The World map's data: where it comes from, and how it is shown - as spots
 * of heat or as 3D columns (docs/globe.md). Small parts of their own, so any
 * layout can place them.
 */

const ACCEPT = '.h3dday,.aa,.ab,.ac,.ad,.ae,.tar,.csv,.tsv,.txt,.json,.geojson,.tif,.tiff,.asc,.grd,text/csv,application/json,application/geo+json,image/tiff';

/** A cell's or a radius' size in words. */
export function useSizeText(): (m: number) => string {
  const u = useUnits();
  return (m) => formatDistance(m, u, m >= 10_000 || m < 1000 ? 0 : 1);
}

export function measureText(m: Measure, columns: Array<{ name: string }>): string {
  return m.kind === 'count' ? t('globe.columns.measure.count') : t(`globe.columns.measure.${m.kind}`, { column: columns[m.column]?.name ?? '' });
}

/** Opens files, takes the loaded data, or shows the example. */
export function GlobeDataSource() {
  useLang();
  const busy = useGlobeLayers((s) => s.busy);
  const error = useGlobeLayers((s) => s.error);
  const missing = useGlobeLayers((s) => s.missing);
  const data = useGlobeLayers((s) => s.data);
  const tracks = useGlobeLayers((s) => s.tracks);
  const days = useGlobeLayers((s) => !!s.days);
  const heat = useGlobeStore((s) => s.heat);
  const dataset = useStore((s) => s.dataset);
  const file = useRef<HTMLInputElement>(null);
  const placed = datasetOnEarth(dataset);
  return (
    <>
      <p className="hint">{t('globe.data.hint')}</p>
      <div className="row globe-buttons">
        <button type="button" disabled={!!busy} data-usage="globe:open" onClick={() => file.current?.click()}>
          {t('globe.data.open')}
        </button>
        <button type="button" disabled={!!busy || !placed} title={placed ? undefined : t('globe.heat.dataNotPlaced')} data-usage="globe:loaded" onClick={() => dataset && void dataFromDataset(dataset)}>
          {t('globe.heat.fromData')}
        </button>
        <button type="button" disabled={!!busy} title={t('globe.data.peopleTitle')} data-usage="globe:people" onClick={() => void loadPeople()}>
          {t('globe.data.people')}
        </button>
      </div>
      <input
        ref={file}
        type="file"
        multiple
        accept={ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = [...(e.target.files ?? [])];
          e.target.value = '';
          void loadGlobeFiles(f);
        }}
      />
      {missing && (
        <p className="hint" role="status">
          {t('globe.data.missing')}
        </p>
      )}
      {busy && (
        <p className="hint" role="status">
          {busy.share === null ? t('globe.data.reading', { name: busy.name }) : t('globe.data.readingShare', { name: busy.name, share: num(busy.share * 100) })}
        </p>
      )}
      {error && <p className="hint bad">{error}</p>}
      {data && (
        <>
          {tracks && <GlobePathNote />}
          {!tracks?.places && !days && (
          <p className="hint">
            {heat ? t('globe.heat.counts', { points: int(heat.points.count), rows: int(data.rows), name: data.name }) : `${t('globe.data.counts', { n: data.count, name: data.name })} ${t('globe.data.tooManyForSpots')}`}
            {data.sourceCells !== null && ` ${t('globe.data.sourceCells', { n: int(data.sourceCells) })}`}
            {data.skipped > 0 && ` ${t('globe.heat.skipped', { n: int(data.skipped) })}`}
          </p>
          )}
          <GlobeModePicker />
          <button type="button" data-usage="globe:remove" onClick={clearGlobeData}>
            {t('globe.data.remove')}
          </button>
        </>
      )}
    </>
  );
}

/** Spots, columns or neither: also over the view itself. */
export function GlobeModePicker() {
  useLang();
  const mode = useGlobeLayers((s) => s.mode);
  const spots = useGlobeLayers((s) => s.spots);
  const paths = useGlobeLayers((s) => !!s.tracks);
  const grid = useGlobeLayers((s) => !!s.grid);
  const rows = useGlobeLayers((s) => !s.tracks?.places);
  return (
    <Segmented
      value={mode}
      options={[
        ...(paths ? [{ value: 'paths' as const, label: t('globe.data.mode.paths'), title: t('globe.data.mode.pathsTitle') }] : grid ? [{ value: 'paths' as const, label: t('globe.data.mode.density'), title: t('globe.data.mode.densityTitle') }] : []),
        ...(rows ? [{ value: 'spots' as const, label: t('globe.data.mode.spots'), title: spots ? t('globe.data.mode.spotsTitle') : t('globe.data.tooManyForSpots'), disabled: !spots }] : []),
        { value: 'columns' as const, label: t('globe.data.mode.columns'), title: t('globe.data.mode.columnsTitle') },
        { value: 'none' as const, label: t('globe.data.mode.none'), title: t('globe.data.mode.noneTitle') },
      ]}
      onChange={setMode}
    />
  );
}

/** The heat's own settings. */
export function GlobeSpotControls() {
  useLang();
  const heat = useGlobeStore((s) => s.heat);
  const size = useSizeText();
  if (!heat) return null;
  const patch = useGlobeStore.getState().patchHeat;
  return (
    <>
      <Slider label={t('globe.heat.radius')} hint={t('globe.heat.radiusHint')} value={heat.radius} min={2} max={500_000} logarithmic format={size} onChange={(v) => setRadius(v)} />
      {!heat.auto && (
        <button type="button" onClick={() => setRadius('auto')}>
          {t('globe.heat.radiusAuto')}
        </button>
      )}
      <Slider label={t('globe.heat.strength')} value={heat.gain} min={0.1} max={20} logarithmic format={(v) => `${num(v, 1)}×`} onChange={(v) => patch({ gain: v })} />
      <Slider label={t('globe.heat.opacity')} value={heat.opacity} min={0} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => patch({ opacity: v })} />
      {heat.scale === 0 && <p className="hint">{t('globe.heat.scaling')}</p>}
    </>
  );
}

const KINDS: MeasureKind[] = ['sum', 'avg', 'max'];
const code = (m: Measure | null) => (m ? `${m.kind}:${m.kind === 'count' ? 0 : m.column}` : '');
const decode = (v: string): Measure => ({ kind: v.split(':')[0] as MeasureKind, column: Number(v.split(':')[1]) });
const NO_COLUMNS: Array<{ name: string }> = [];

function MeasureSelect({ label, value, onChange, same }: { label: string; value: Measure | null; onChange: (m: Measure | null) => void; same?: boolean }) {
  const columns = useGlobeLayers((s) => s.data?.columns) ?? NO_COLUMNS;
  return (
    <div className="field">
      <div className="label">
        <span>{label}</span>
      </div>
      <select value={code(value)} aria-label={label} onChange={(e) => onChange(e.target.value ? decode(e.target.value) : null)}>
        {same && <option value="">{t('globe.columns.sameAsHeight')}</option>}
        <option value="count:0">{t('globe.columns.measure.count')}</option>
        {columns.map((_, i) =>
          KINDS.map((kind) => (
            <option key={`${kind}:${i}`} value={`${kind}:${i}`}>
              {measureText({ kind, column: i }, columns)}
            </option>
          )),
        )}
      </select>
    </div>
  );
}

/** What the columns show and how they look. */
export function GlobeColumnControls() {
  useLang();
  const data = useGlobeLayers((s) => s.data);
  const height = useGlobeLayers((s) => s.height);
  const colour = useGlobeLayers((s) => s.colour);
  const order = useGlobeLayers((s) => s.order);
  const scale = useGlobeLayers((s) => s.scale);
  const look = useGlobeLayers((s) => s.look);
  const size = useSizeText();
  if (!data) return null;
  const { set, patchLook } = useGlobeLayers.getState();
  const finest = Math.min(18, finestFor(data.order));
  const shown = order ?? (scale ? Math.round(Math.log2(cellSize(0) / scale.size)) : finest);
  const shapes: Array<{ value: ColumnShape; label: string }> = [
    { value: 'round', label: t('globe.columns.shape.round') },
    { value: 'square', label: t('globe.columns.shape.square') },
    { value: 'hexagon', label: t('globe.columns.shape.hexagon') },
  ];
  return (
    <>
      <MeasureSelect label={t('globe.columns.height')} value={height} onChange={(m) => m && set({ height: m })} />
      <MeasureSelect label={t('globe.columns.colour')} value={colour} same onChange={(m) => set({ colour: m })} />
      <div className="field">
        <div className="label">
          <span>{t('globe.columns.size')}</span>
          <span className="val">{t('globe.columns.sizeValue', { size: size(cellSize(shown)) })}</span>
        </div>
        <div className="row">
          <input type="range" min={2} max={finest} step={1} value={Math.max(2, Math.min(finest, shown))} aria-label={t('globe.columns.size')} data-usage="globe:cell" onChange={(e) => set({ order: Number(e.target.value) })} />
          <button type="button" className={order === null ? 'on' : ''} aria-pressed={order === null} title={t('globe.columns.sizeAutoTitle')} data-usage="globe:cellAuto" onClick={() => set({ order: order === null ? shown : null })}>
            {t('globe.columns.sizeAuto')}
          </button>
        </div>
        {scale?.coarser && <div className="hint">{t('globe.columns.coarser', { size: size(scale.size) })}</div>}
      </div>
      <Slider label={t('globe.columns.tall')} value={look.height} min={0} max={60} step={0.5} format={(v) => num(v, 1)} onChange={(v) => patchLook({ height: Math.max(0, v) })} />
      <div className="field">
        <div className="label">
          <span>{t('globe.columns.scale')}</span>
        </div>
        <Segmented
          value={look.curve < 1 ? 'raised' : 'even'}
          options={[
            { value: 'even', label: t('globe.columns.scale.even'), title: t('globe.columns.scale.evenTitle') },
            { value: 'raised', label: t('globe.columns.scale.raised'), title: t('globe.columns.scale.raisedTitle') },
          ]}
          onChange={(v) => patchLook({ curve: v === 'raised' ? 0.5 : 1 })}
        />
      </div>
      <div className="field">
        <div className="label">
          <span>{t('globe.columns.shape')}</span>
        </div>
        <Segmented value={look.shape} options={shapes} onChange={(shape) => patchLook({ shape })} />
      </div>
      <div className="field">
        <div className="label">
          <span>{t('globe.columns.ramp')}</span>
        </div>
        <RampPicker value={look.ramp} onChange={(ramp) => patchLook({ ramp })} />
      </div>
      <Slider label={t('globe.columns.width')} value={look.width} min={0.1} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => patchLook({ width: Math.max(0.05, Math.min(1, v)) })} />
      <Slider label={t('globe.columns.solid')} value={look.opacity} min={0.1} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => patchLook({ opacity: Math.max(0.05, Math.min(1, v)) })} />
    </>
  );
}

export function RampPicker({ value, onChange, ids = RAMP_IDS }: { value: RampId; onChange: (r: RampId) => void; ids?: RampId[] }) {
  return (
    <div className="globe-ramps">
      {ids.map((id) => (
        <button key={id} type="button" className={id === value ? 'on' : ''} aria-pressed={id === value} title={t(`globe.columns.ramp.${id}`)} aria-label={t(`globe.columns.ramp.${id}`)} onClick={() => onChange(id)}>
          <i style={{ background: rampCss(id) }} />
        </button>
      ))}
    </div>
  );
}
