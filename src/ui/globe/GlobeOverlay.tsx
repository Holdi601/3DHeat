import { int, num, t, useLang } from '../../i18n';
import { airlineName } from '../../globe/airlines';
import { useStory } from '../../globe/storyStore';
import { valuesNow } from '../../globe/choropleth';
import { measured, type Measure } from '../../globe/data';
import { midOf, scaleEnds } from '../../globe/densityGl';
import { clearArea } from '../../globe/layerActions';
import { useGlobeLayers } from '../../globe/layerStore';
import { rampCss } from '../../globe/ramps';
import { legendNumber } from '../HeatLegend';
import { GlobeBasePicker, PickedTags, useRegions } from './GlobeCountries';
import { GlobePlay } from './GlobePlay';
import { RecordingButton, RecordingPlay, UnitHoverBox } from './GlobeRecording';
import { GlobeChartsButton } from './GlobeCharts';
import { GlobePinAsk, GlobePinButton } from './GlobePins';
import { StoryBar } from './GlobeStory';
import { GlobeAlone } from '../session/GlobeAlone';
import { GlobeValueLegend, useValueText } from './GlobeValues';
import { areaText } from './storyWords';
import { valueText } from './valueText';
import { GlobeModePicker, measureText, useSizeText } from './GlobeData';

/**
 * Over the World map itself: the switches used all the time (spots or
 * columns, countries, the earth's colours), the total, the legend, and what
 * is under the pointer.
 */
export function GlobeOverlay() {
  useLang();
  // A story writes its own words over the picture.
  if (useStory((s) => s.at !== null)) return <StoryBar />;
  return (
    <>
      <GlobeBar />
      <GlobeTotal />
      <div className="globe-legends">
        <GlobeValueLegend />
        <GlobeLegend />
      </div>
      <div className="globe-plays">
        <GlobeAlone />
        <RecordingPlay />
        <GlobePlay />
      </div>
      <GlobeHoverBox />
      <UnitHoverBox />
      <GlobePinAsk />
    </>
  );
}

export function GlobeBar() {
  useLang();
  const data = useGlobeLayers((s) => !!s.data);
  const show = useGlobeLayers((s) => s.countries.show);
  const { patchCountries } = useGlobeLayers.getState();
  return (
    <div className="globe-bar" role="toolbar" aria-label={t('globe.data.title')}>
      <RecordingButton />
      {data && <GlobeModePicker />}
      <button type="button" className={show ? 'on' : ''} aria-pressed={show} title={t('globe.countries.buttonTitle')} data-usage="globe:countries" onClick={() => patchCountries({ show: !show })}>
        {t('globe.countries.button')}
      </button>
      <GlobeChartsButton />
      <GlobePinButton />
      <GlobeBasePicker />
    </div>
  );
}

/** Where is counted, in words, in the current language's names. */
function useAreaText(): string {
  const totals = useGlobeLayers((s) => s.totals);
  const regions = useGlobeLayers((s) => s.regions);
  const data = useGlobeLayers((s) => s.data);
  useRegions(totals?.filter.set ?? 'countries', !!totals?.filter.regions.length);
  return areaText({ totals, regions, data });
}

/** The large number: the total of the area, exactly, from the rows. */
export function GlobeTotal() {
  useLang();
  const data = useGlobeLayers((s) => s.data);
  const totals = useGlobeLayers((s) => s.totals);
  const height = useGlobeLayers((s) => s.height);
  const picked = useGlobeLayers((s) => s.picked);
  const grid = useGlobeLayers((s) => s.grid);
  // Paths and grids are counted in cells, not in rows somebody wrote.
  const cells = useGlobeLayers((s) => !!s.tracks?.places || !!s.grid || !!s.data?.sourceCells);
  const area = useAreaText();
  if (!data && !picked.length) return null;
  // A grid without a unit has no total worth saying, only shares.
  const plainValue = !(grid ? grid.unitless : data?.unitless) || height.kind === 'count';
  const kept = totals ? measured(totals.kept, height.kind) : NaN;
  const all = totals ? measured(totals.all, height.kind) : NaN;
  const added = height.kind === 'count' || height.kind === 'sum';
  const said = !!data && !!totals && (plainValue || !!area);
  if (!said && !picked.length && !area) return null;
  return (
    <div className="globe-total">
      {said && (
        <>
          <div className="globe-total-of">{measureText(height, data.columns)}</div>
          {plainValue ? <div className="globe-total-value">{valueText(kept)}</div> : added && <div className="globe-total-value">{num((kept / all) * 100, 2)} %</div>}
          {!plainValue && added && <div className="globe-total-share">{t('globe.total.share')}</div>}
          <div className="globe-total-area">{area || t('globe.total.all')}</div>
          {area && plainValue && added && all > 0 && <div className="globe-total-share">{t('globe.total.of', { share: num((kept / all) * 100, 2), total: legendNumber(all) })}</div>}
          {height.kind !== 'count' && <div className="globe-total-share">{t(cells ? 'globe.total.cells' : 'globe.total.rows', { n: totals.kept.rows })}</div>}
        </>
      )}
      <PickedTags />
      {area && data && (
        <button type="button" className="globe-total-clear" data-usage="globe:everywhere" onClick={clearArea}>
          {t('globe.total.clear')}
        </button>
      )}
    </div>
  );
}

export function GlobeLegend() {
  useLang();
  const data = useGlobeLayers((s) => s.data);
  const mode = useGlobeLayers((s) => s.mode);
  const scale = useGlobeLayers((s) => s.scale);
  const tracks = useGlobeLayers((s) => s.tracks);
  const grid = useGlobeLayers((s) => s.grid);
  const height = useGlobeLayers((s) => s.height);
  const colour = useGlobeLayers((s) => s.colour);
  const look = useGlobeLayers((s) => s.look);
  const size = useSizeText();
  if (mode === 'paths' && (tracks || grid)) return <PathLegend />;
  if (!data || mode !== 'columns' || !scale) return null;
  const c: Measure = colour ?? height;
  // A grid that does not say what it counts has no numbers worth reading.
  const words = (m: Measure) => !!data.unitless && m.kind !== 'count';
  const [lo, hi] = scale.colour;
  return (
    <div className="globe-legend">
      <div className="globe-legend-title">{t('globe.legend.cells', { measure: measureText(c, data.columns), size: size(scale.size) })}</div>
      <div className="globe-legend-ramp" title={words(c) ? undefined : t('globe.legend.above', { v: valueText(hi) })}>
        <i style={{ background: rampCss(look.ramp) }} />
        <div>
          <span>{words(c) ? t('globe.legend.quiet') : legendNumber(lo)}</span>
          {!words(c) && <span>{legendNumber((lo + hi) / 2)}</span>}
          <span>{words(c) ? t('globe.legend.busiest') : `≥ ${legendNumber(hi)}`}</span>
        </div>
      </div>
      <div className="globe-legend-height">
        <svg width="10" height="26" viewBox="0 0 10 26" aria-hidden="true">
          <rect x="2" y="1" width="6" height="24" rx="2" fill="currentColor" opacity="0.75" />
        </svg>
        <span>
          {colour && `${measureText(height, data.columns)} – `}
          {t(look.curve < 1 ? 'globe.legend.fullRaised' : 'globe.legend.full', { v: words(height) ? t('globe.legend.busiest') : legendNumber(scale.height[1]) })}
        </span>
      </div>
    </div>
  );
}

function PathLegend() {
  const look = useGlobeLayers((s) => s.traffic);
  const tracks = useGlobeLayers((s) => s.tracks);
  const grid = useGlobeLayers((s) => s.grid);
  const name = useGlobeLayers((s) => s.data?.name ?? '');
  const { ranks } = (tracks ?? grid)!;
  const scale = { ranks, kind: look.scale, cells: !tracks };
  const [lo, hi] = scaleEnds(scale);
  const days = useGlobeLayers((s) => !!s.days);
  const words = !tracks && grid!.unitless;
  const mid = midOf(scale);
  return (
    <div className="globe-legend">
      <div className="globe-legend-title">{tracks || days ? t('globe.legend.paths') : t(words ? 'globe.legend.gridPlain' : grid!.measured ? 'globe.legend.gridMeasured' : 'globe.legend.grid', { name })}</div>
      <div className="globe-legend-ramp">
        <i style={{ background: rampCss(look.ramp) }} />
        <div>
          <span>{words ? t('globe.legend.quiet') : legendNumber(lo)}</span>
          {!words && <span>{legendNumber(mid)}</span>}
          <span>{words ? t('globe.legend.busiest') : `≥ ${legendNumber(hi)}`}</span>
        </div>
      </div>
      <div className="globe-total-share">{t(look.scale === 'log' ? 'globe.legend.stepsLog' : 'globe.legend.stepsRank')}</div>
    </div>
  );
}

export function GlobeHoverBox() {
  useLang();
  const hover = useGlobeLayers((s) => s.hover);
  const data = useGlobeLayers((s) => s.data);
  const height = useGlobeLayers((s) => s.height);
  const colour = useGlobeLayers((s) => s.colour);
  const set = useGlobeLayers((s) => s.countries.set);
  const picked = useGlobeLayers((s) => s.picked);
  const size = useSizeText();
  const countries = useRegions('countries', !!hover?.country);
  const regions = useRegions(set, !!hover?.region);
  if (!hover) return null;
  const style = { left: hover.x, top: hover.y };
  if (hover.cell && data) {
    const country = countries?.find((r) => r.id === hover.country)?.name;
    const place = hover.near?.name;
    const where = place && country ? t('globe.hover.nearIn', { place, country }) : country ? t('globe.hover.at', { country }) : place ? t('globe.hover.near', { place }) : ' ';
    return (
      <div className="globe-hover" style={style}>
        <strong>{valueText(hover.cell.value)}</strong>
        <span>{measureText(height, data.columns)}</span>
        {colour && hover.cell.colour !== null && (
          <span>
            {measureText(colour, data.columns)}: {valueText(hover.cell.colour)}
          </span>
        )}
        <span>{where}</span>
        <span className="dim">{t('globe.hover.cell', { n: hover.cell.rows, size: size(hover.cell.size) })}</span>
      </div>
    );
  }
  if (hover.mover) {
    const { label, name, type } = hover.mover;
    if (!label) return null;
    return (
      <div className="globe-hover" style={style}>
        <strong>{label}</strong>
        {name && <span>{airlineName(name)}</span>}
        {type && <span className="dim">{type}</span>}
      </div>
    );
  }
  const r = regions?.find((x) => x.id === hover.region);
  if (!r) return null;
  return (
    <div className="globe-hover" style={style}>
      <strong>{r.name}</strong>
      <RegionValue id={r.id} />
      <span className="dim">{t('globe.total.area', { area: int(r.area / 1e6) })}</span>
      <span className="dim">{t(picked.includes(r.id) ? 'globe.hover.unpick' : 'globe.hover.pick')}</span>
    </div>
  );
}

/** The value a region is coloured by. */
function RegionValue({ id }: { id: string }) {
  const text = useValueText();
  const s = useGlobeLayers();
  const v = valuesNow(s);
  if (!v || v.set !== s.countries.set) return null;
  const x = v.of.get(id);
  return (
    <span>
      {text}: {x === undefined ? t('globe.values.no') : valueText(x)}
    </span>
  );
}
