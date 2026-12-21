import { useMemo, useRef, useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import { airlineName } from '../../globe/airlines';
import { BANDS } from '../../globe/days';
import { saveDay, setBands, setMeasured } from '../../globe/layerActions';
import { useGlobeLayers, type TrafficLook } from '../../globe/layerStore';
import { RAMP_IDS, type RampId } from '../../globe/ramps';
import { EVERY_TRACK, filtersTracks, type TrackCount } from '../../globe/tracks';
import { useUnits } from '../../state/unitsStore';
import { formatIn } from '../../units/format';
import { Check, Segmented, Slider } from '../controls';
import { RampPicker, useSizeText } from './GlobeData';

/** Paths on the World map (flights, ships, vehicles): how they are drawn, and which are counted. */

const RAMPS: RampId[] = ['traffic', ...RAMP_IDS];

export function GlobePathLook() {
  useLang();
  const look = useGlobeLayers((s) => s.traffic);
  const gap = useGlobeLayers((s) => s.gap);
  const tracks = useGlobeLayers((s) => s.tracks);
  const size = useSizeText();
  if (!tracks) return null;
  const { patchTraffic, set } = useGlobeLayers.getState();
  const width = look.width ?? (tracks.info.air ? 500 : Math.max(2, tracks.info.tolerance * 6));
  const heights: Array<{ value: string; label: string; title: string }> = [
    { value: '0', label: t('globe.paths.flat'), title: t('globe.paths.flatTitle') },
    { value: '1', label: t('globe.paths.real'), title: t('globe.paths.realTitle') },
    { value: '10', label: t('globe.paths.tall', { n: 10 }), title: t('globe.paths.tallTitle') },
  ];
  return (
    <>
      <div className="field">
        <div className="label">
          <span>{t('globe.paths.height')}</span>
        </div>
        <Segmented value={String(look.height)} options={heights} onChange={(v) => patchTraffic({ height: Number(v) })} />
      </div>
      <TrafficScale look={look} />
      <Slider label={t('globe.paths.width')} hint={t('globe.paths.widthHint')} value={width} min={1} max={20_000} logarithmic format={size} onChange={(v) => patchTraffic({ width: Math.max(0.5, v) })} />
      <Slider label={t('globe.paths.gap')} hint={t('globe.paths.gapHint')} value={gap / 60} min={1} max={600} logarithmic format={(v) => t('globe.paths.minutes', { n: num(v) })} onChange={(v) => set({ gap: Math.max(60, v * 60) })} />
    </>
  );
}

/** A raster shown as itself: what its numbers are, and its colours. */
export function GlobeGridLook() {
  useLang();
  const look = useGlobeLayers((s) => s.traffic);
  const grid = useGlobeLayers((s) => s.grid);
  const size = useSizeText();
  const days = useGlobeLayers((s) => !!s.days);
  if (!grid) return null;
  if (days) return <TrafficScale look={look} />;
  return (
    <>
      <TrafficScale look={look} />
      <div className="field">
        <div className="label">
          <span>{t('globe.grid.numbers')}</span>
        </div>
        <Segmented
          value={grid.measured ? 'measured' : 'counted'}
          options={[
            { value: 'counted', label: t('globe.grid.counted'), title: t('globe.grid.countedTitle') },
            { value: 'measured', label: t('globe.grid.measured'), title: t('globe.grid.measuredTitle') },
          ]}
          onChange={(v) => void setMeasured(v === 'measured')}
        />
      </div>
      <Check label={t('globe.grid.unitless')} title={t('globe.grid.unitlessTitle')} checked={grid.unitless} onChange={(unitless) => useGlobeLayers.getState().set({ grid: { ...grid, unitless } })} />
      <p className="hint">
        {t('globe.grid.size', { w: int(grid.width), h: int(grid.height), size: size(grid.cellMetres), n: int(grid.filled) })}
        {grid.block > 1 && ` ${t('globe.grid.blocks', { n: grid.block })}`}
      </p>
    </>
  );
}

/** How values become colours, for paths and for traffic grids alike. */
export function TrafficScale({ look }: { look: TrafficLook }) {
  const { patchTraffic } = useGlobeLayers.getState();
  return (
    <>
      <div className="field">
        <div className="label">
          <span>{t('globe.traffic.scale')}</span>
        </div>
        <Segmented
          value={look.scale}
          options={[
            { value: 'log', label: t('globe.traffic.log'), title: t('globe.traffic.logTitle') },
            { value: 'rank', label: t('globe.traffic.rank'), title: t('globe.traffic.rankTitle') },
          ]}
          onChange={(scale) => patchTraffic({ scale })}
        />
      </div>
      <div className="field">
        <div className="label">
          <span>{t('globe.columns.ramp')}</span>
        </div>
        <RampPicker ids={RAMPS} value={look.ramp} onChange={(ramp) => patchTraffic({ ramp })} />
      </div>
      <Slider label={t('globe.columns.solid')} value={look.opacity} min={0.1} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => patchTraffic({ opacity: Math.max(0.05, Math.min(1, v)) })} />
    </>
  );
}

/**
 * Bars to choose a range on: drag over them, or click one; a click on the
 * only one chosen, or a double click, chooses all again.
 */
function RangeBars({ label, values, range, text, onChange }: { label: string; values: number[]; range: [number, number] | null; text: (from: number, to: number) => string; onChange: (r: [number, number] | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<number | null>(null);
  const top = Math.max(...values, 1e-9);
  const n = values.length;
  const inside = (i: number) => !range || (range[0] <= range[1] ? i >= range[0] && i < range[1] : i >= range[0] || i < range[1]);
  const at = (x: number) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / Math.max(1, r.width)) * n)));
  };
  return (
    <div className="field">
      <div className="label">
        <span>{label}</span>
        <span className="val">{range ? text(range[0], range[1]) : t('globe.paths.all')}</span>
      </div>
      <div
        ref={box}
        className="globe-bars"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={n}
        aria-valuenow={range?.[0] ?? 0}
        aria-valuetext={range ? text(range[0], range[1]) : t('globe.paths.all')}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const i = at(e.clientX);
          from.current = i;
          onChange(range && range[0] === i && range[1] === i + 1 ? null : [i, i + 1]);
        }}
        onPointerMove={(e) => {
          if (from.current === null) return;
          const i = at(e.clientX);
          const a = Math.min(from.current, i);
          const b = Math.max(from.current, i) + 1;
          if (i !== from.current || (range && range[1] - range[0] > 1)) onChange(a === 0 && b === n ? null : [a, b]);
        }}
        onPointerUp={() => (from.current = null)}
        onPointerCancel={() => (from.current = null)}
        onDoubleClick={() => onChange(null)}
        onKeyDown={(e) => {
          const [a, b] = range ?? [0, n];
          const w = b - a;
          let next: [number, number] | null | undefined;
          if (e.key === 'ArrowRight') next = range ? (e.shiftKey ? [a, Math.min(n, b + 1)] : b < n ? [a + 1, b + 1] : range) : [0, 1];
          else if (e.key === 'ArrowLeft') next = range ? (e.shiftKey ? [a, Math.max(a + 1, b - 1)] : a > 0 ? [a - 1, a - 1 + w] : range) : [n - 1, n];
          else if (e.key === 'Escape') next = null;
          if (next === undefined) return;
          e.preventDefault();
          e.stopPropagation();
          onChange(next);
        }}
      >
        {values.map((v, i) => (
          <i key={i} className={inside(i) ? 'on' : ''} title={text(i, i + 1)} style={{ height: `${Math.max(3, (v / top) * 100)}%` }} />
        ))}
      </div>
    </div>
  );
}

const LIST = 40;

/** Names to choose several of, the most frequent first. */
function ManyPicker({ label, search, all, chosen, name, onChange }: { label: string; search: string; all: TrackCount[]; chosen: string[]; name: (k: string) => string; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const q = text.trim().toLowerCase();
  const found = useMemo(() => (q ? all.filter((x) => x.key.toLowerCase().startsWith(q) || name(x.key).toLowerCase().includes(q)) : all), [all, q, name]);
  const rows = q ? found : [...all.filter((x) => chosen.includes(x.key)), ...found.filter((x) => !chosen.includes(x.key))];
  const flip = (k: string) => onChange(chosen.includes(k) ? chosen.filter((x) => x !== k) : [...chosen, k]);
  return (
    <div className="field">
      <div className="label">
        <span>{label}</span>
        <span className="val">{chosen.length ? int(chosen.length) : t('globe.paths.all')}</span>
      </div>
      <div className="globe-regions globe-many">
        <input
          type="search"
          value={text}
          placeholder={search}
          aria-label={search}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !q || !found.length) return;
            e.preventDefault();
            flip(found[0].key);
            setText('');
          }}
        />
        <ul>
          {rows.slice(0, LIST).map((x) => (
            <li key={x.key}>
              <button type="button" className={`globe-region${chosen.includes(x.key) ? ' on' : ''}`} aria-pressed={chosen.includes(x.key)} onClick={() => flip(x.key)}>
                <span>{name(x.key)}</span>
                <small>{int(x.legs)}</small>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Days opened from their summaries: what they hold, and which heights are counted. */
export function GlobeDays() {
  useLang();
  const u = useUnits();
  const d = useGlobeLayers((s) => s.days);
  const bands = useGlobeLayers((s) => s.bands);
  if (!d) return null;
  const metres = (m: number) => formatIn('altitude', m, u, 0);
  const date = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
  const top = (list: TrackCount[], name: (k: string) => string) => list.slice(0, 8).map((x) => `${name(x.key)} ${int(x.legs)}`).join(' · ');
  return (
    <>
      <p className="hint">{t('globe.days.counts', { n: d.days.length, from: date(d.from), to: date(d.to), legs: int(d.legs), read: int(d.read) })}</p>
      <RangeBars
        label={t('globe.paths.band')}
        values={d.byBand}
        range={bands}
        text={(a, b) => (b >= BANDS.length ? t('globe.paths.above', { h: metres(Math.max(0, BANDS[a][0])) }) : t('globe.paths.fromTo', { a: metres(Math.max(0, BANDS[a][0])), b: metres(BANDS[b - 1][1]) }))}
        onChange={(r) => void setBands(r)}
      />
      <p className="hint">{t('globe.days.airlines', { list: top(d.airlines, airlineName) })}</p>
      <p className="hint">{t('globe.days.types', { list: top(d.types, same) })}</p>
      <p className="hint">{t('globe.days.joined', { n: num(d.gap / 60) })}</p>
      {d.left.length > 0 && <p className="hint bad">{t('globe.days.left', { names: d.left.join(', ') })}</p>}
    </>
  );
}

const same = (k: string) => k;

export function GlobePathFilter() {
  useLang();
  const u = useUnits();
  const tracks = useGlobeLayers((s) => s.tracks);
  const f = useGlobeLayers((s) => s.trackFilter);
  if (!tracks) return null;
  const { info } = tracks;
  const { patchTrackFilter, set } = useGlobeLayers.getState();
  const metres = (m: number) => formatIn('altitude', m, u, 0);
  const top = info.byHeight.length;
  return (
    <>
      <div className="field">
        <div className="label">
          <span>{t('globe.paths.who')}</span>
        </div>
        <input type="search" className="globe-wide" value={f.text} placeholder={t(info.air ? 'globe.paths.whoAir' : 'globe.paths.whoOther')} aria-label={t('globe.paths.who')} spellCheck={false} onChange={(e) => patchTrackFilter({ text: e.target.value })} />
      </div>
      {info.byHeight.some((v, i) => i > 0 && v > 0) && (
        <RangeBars
          label={t('globe.paths.band')}
          values={info.byHeight}
          range={f.alt ? [Math.round(f.alt[0] / 1000), f.alt[1] >= 1e6 ? top : Math.round(f.alt[1] / 1000)] : null}
          text={(a, b) => (b >= top ? t('globe.paths.above', { h: metres(a * 1000) }) : t('globe.paths.fromTo', { a: metres(a * 1000), b: metres(b * 1000) }))}
          onChange={(r) => patchTrackFilter({ alt: r && [r[0] === 0 ? -1000 : r[0] * 1000, r[1] >= top ? 1e6 : r[1] * 1000] })}
        />
      )}
      {info.from > 1e8 && (
        <RangeBars
          label={t('globe.paths.hoursOfDay')}
          values={info.byHour}
          range={f.hours}
          text={(a, b) => t('globe.paths.fromTo', { a: `${a}:00`, b: `${b}:00` })}
          onChange={(hours) => patchTrackFilter({ hours })}
        />
      )}
      {info.types.length > 1 && <ManyPicker label={t('globe.paths.types')} search={t('globe.paths.findType')} all={info.types} chosen={f.types} name={same} onChange={(types) => patchTrackFilter({ types })} />}
      {info.airlines.length > 1 && <ManyPicker label={t('globe.paths.airlines')} search={t('globe.paths.findAirline')} all={info.airlines} chosen={f.airlines} name={airlineName} onChange={(airlines) => patchTrackFilter({ airlines })} />}
      {info.air && <Check label={t('globe.paths.ground')} checked={f.ground} onChange={(ground) => patchTrackFilter({ ground })} />}
      {filtersTracks(f) && (
        <button type="button" data-usage="globe:pathsAll" onClick={() => set({ trackFilter: EVERY_TRACK })}>
          {t('globe.paths.showAll')}
        </button>
      )}
    </>
  );
}

/** What was read, and what was done to it: said in full. */
export function GlobePathNote() {
  useLang();
  const size = useSizeText();
  const tracks = useGlobeLayers((s) => s.tracks);
  if (!tracks) return null;
  const i = tracks.info;
  return (
    <>
    <p className="hint">
      {t(i.air ? 'globe.paths.countsAir' : 'globe.paths.counts', { crafts: int(i.crafts), legs: int(i.legs), read: int(i.read) })} {t('globe.paths.thinned', { points: int(i.points), size: size(i.tolerance) })}
      {i.bad > 0 && ` ${t('globe.heat.skipped', { n: int(i.bad) })}`}
    </p>
      {i.air && tracks.places && (
        <button type="button" title={t('globe.days.saveTitle')} data-usage="globe:saveDay" onClick={() => void saveDay()}>
          {t('globe.days.save')}
        </button>
      )}
    </>
  );
}
