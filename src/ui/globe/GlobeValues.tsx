import { useMemo } from 'react';
import { int, t, useLang } from '../../i18n';
import { valuesNow, type ValueLook } from '../../globe/choropleth';
import { colourBy } from '../../globe/layerActions';
import { useGlobeLayers } from '../../globe/layerStore';
import { RAMP_IDS, rampCss } from '../../globe/ramps';
import { legendNumber } from '../HeatLegend';
import { Segmented, Slider } from '../controls';
import { flyToRegion, useRegions } from './GlobeCountries';
import { measureText, RampPicker } from './GlobeData';
import { valueText } from './valueText';

/** Countries on the World map coloured by a value: from a table, from shapes with values, or counted from the rows. */

const LIST = 60;

/** What the colours show, in words. */
export function useValueText(): string {
  useLang();
  const v = useGlobeLayers((s) => s.values);
  const table = useGlobeLayers((s) => s.table);
  const shapes = useGlobeLayers((s) => s.shapes);
  const rows = useGlobeLayers((s) => s.rowsBy);
  const data = useGlobeLayers((s) => s.data);
  if (!v) return '';
  const columns = v.source === 'table' ? (table?.columns ?? []) : v.source === 'shapes' ? (shapes?.columns ?? []) : [];
  let name = v.source === 'rows' ? (rows && data ? measureText(rows.measure, data.columns) : '') : (columns[v.column] ?? '');
  if (v.per === 'area') name = t('globe.values.perArea', { name });
  else if (typeof v.per === 'number') name = t('globe.values.perColumn', { name, other: columns[v.per] ?? '' });
  const time = v.source === 'table' ? table?.times[v.time] : undefined;
  return time ? `${name}, ${time}` : name;
}

export function GlobeValueControls() {
  useLang();
  const v = useGlobeLayers((s) => s.values);
  const table = useGlobeLayers((s) => s.table);
  const shapes = useGlobeLayers((s) => s.shapes);
  const data = useGlobeLayers((s) => !!s.data);
  if (!table && !shapes?.columns.length && !data) return <p className="hint">{t('globe.values.hint')}</p>;
  const columns = v?.source === 'table' ? (table?.columns ?? []) : v?.source === 'shapes' ? (shapes?.columns ?? []) : [];
  const key = v ? `${v.source}:${v.source === 'rows' ? 0 : v.column}` : '';
  const pick = (k: string) => {
    if (!k) return colourBy(null);
    const [source, column] = k.split(':');
    colourBy({ source: source as ValueLook['source'], column: Number(column), per: v?.source === source ? v.per : 'none' });
  };
  return (
    <>
      <label className="field">
        <span className="label">{t('globe.values.by')}</span>
        <select value={key} data-usage="globe:colourBy" onChange={(e) => pick(e.target.value)}>
          <option value="">{t('globe.values.nothing')}</option>
          {data && <option value="rows:0">{t('globe.values.rows')}</option>}
          {table?.columns.map((c, i) => (
            <option key={`t${i}`} value={`table:${i}`}>
              {c}
            </option>
          ))}
          {shapes?.columns.map((c, i) => (
            <option key={`s${i}`} value={`shapes:${i}`}>
              {c}
            </option>
          ))}
        </select>
      </label>
      {v && (
        <>
          {v.source === 'table' && table && table.times.length > 1 && (
            <Slider label={t('globe.values.when')} value={v.time} min={0} max={table.times.length - 1} step={1} format={(x) => table.times[Math.round(x)] ?? ''} onChange={(time) => colourBy({ time: Math.round(time) })} />
          )}
          <label className="field">
            <span className="label">{t('globe.values.per')}</span>
            <select value={String(v.per)} onChange={(e) => colourBy({ per: e.target.value === 'none' || e.target.value === 'area' ? e.target.value : Number(e.target.value) })}>
              <option value="none">{t('globe.values.perNothing')}</option>
              <option value="area">km²</option>
              {columns.map((c, i) =>
                i === v.column ? null : (
                  <option key={i} value={i}>
                    {c}
                  </option>
                ),
              )}
            </select>
          </label>
          <div className="field">
            <div className="label">
              <span>{t('globe.traffic.scale')}</span>
            </div>
            <Segmented
              value={v.scale}
              options={[
                { value: 'even', label: t('globe.values.even'), title: t('globe.values.evenTitle') },
                { value: 'rank', label: t('globe.traffic.rank'), title: t('globe.values.rankTitle') },
              ]}
              onChange={(scale) => colourBy({ scale })}
            />
          </div>
          <div className="field">
            <div className="label">
              <span>{t('globe.columns.ramp')}</span>
            </div>
            <RampPicker ids={RAMP_IDS} value={v.ramp} onChange={(ramp) => colourBy({ ramp })} />
          </div>
          <div className="field">
            <div className="label">
              <span>{t('globe.values.stand')}</span>
            </div>
            <Segmented
              value={v.raised > 0 ? 'raised' : 'flat'}
              options={[
                { value: 'flat', label: t('globe.values.flat'), title: t('globe.values.flatTitle') },
                { value: 'raised', label: t('globe.values.raised'), title: t('globe.values.raisedTitle') },
              ]}
              onChange={(x) => colourBy({ raised: x === 'raised' ? 500 : 0 })}
            />
          </div>
          {v.raised > 0 && <Slider label={t('globe.columns.tall')} value={v.raised} min={20} max={4000} logarithmic format={(x) => `${int(x)} km`} onChange={(raised) => colourBy({ raised: Math.max(1, raised) })} />}
          <Slider label={t('globe.columns.solid')} value={v.opacity} min={0.1} max={1} format={(x) => `${Math.round(x * 100)} %`} onChange={(opacity) => colourBy({ opacity: Math.max(0.05, Math.min(1, opacity)) })} />
          <ValueList />
          {v.source === 'table' && table && table.unknown.length > 0 && <p className="hint">{t('globe.values.unknown', { n: table.unknown.length, names: table.unknown.slice(0, 12).join(', ') })}</p>}
        </>
      )}
    </>
  );
}

/** The regions in order of their value; a click picks one and flies there. */
function ValueList() {
  const s = useGlobeLayers();
  const v = valuesNow(s);
  const list = useRegions(v?.set ?? 'countries', !!v);
  const rows = useMemo(() => {
    if (!v || !list) return [];
    const by = new Map(list.map((r) => [r.id, r]));
    return [...v.of].sort((a, b) => b[1] - a[1]).flatMap(([id, x]) => (by.has(id) ? [{ r: by.get(id)!, x }] : []));
  }, [v, list]);
  if (!rows.length) return null;
  const top = Math.max(rows[0].x, 1e-300);
  return (
    <div className="globe-regions globe-ranks">
      <ul>
        {rows.slice(0, LIST).map(({ r, x }, i) => (
          <li key={r.id}>
            <button
              type="button"
              className={`globe-region${s.picked.includes(r.id) ? ' on' : ''}`}
              aria-pressed={s.picked.includes(r.id)}
              onClick={() => {
                if (!s.picked.includes(r.id)) flyToRegion(r);
                s.togglePick(r.id);
              }}
            >
              <b style={{ width: `${Math.max(0, (x / top) * 100)}%` }} />
              <span>
                {int(i + 1)}. {r.name}
              </span>
              <small>{legendNumber(x)}</small>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > LIST && <p className="hint">{t('globe.values.more', { n: rows.length - LIST })}</p>}
    </div>
  );
}

export function GlobeValueLegend() {
  const s = useGlobeLayers();
  const text = useValueText();
  const v = valuesNow(s);
  if (!s.values || !v?.sorted.length || v.set !== s.countries.set) return null;
  const { sorted } = v;
  const n = sorted.length;
  const lo = s.values.scale === 'even' ? Math.min(0, sorted[0]) : sorted[0];
  const hi = sorted[n - 1];
  const mid = s.values.scale === 'even' ? (lo + hi) / 2 : sorted[Math.max(0, v.below.findIndex((x) => x >= 0.5))];
  return (
    <div className="globe-legend">
      <div className="globe-legend-title">{text}</div>
      <div className="globe-legend-ramp" title={`${valueText(sorted[0])} – ${valueText(hi)}`}>
        <i style={{ background: rampCss(s.values.ramp) }} />
        <div>
          <span>{legendNumber(lo)}</span>
          <span>{legendNumber(mid)}</span>
          <span>{legendNumber(hi)}</span>
        </div>
      </div>
      <div className="globe-total-share">
        {t(s.values.scale === 'even' ? 'globe.legend.stepsEven' : 'globe.values.stepsRank')} {t('globe.values.without', { n })}
      </div>
    </div>
  );
}
