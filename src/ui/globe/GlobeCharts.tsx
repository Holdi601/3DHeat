import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChartView } from '../../charts/ChartView';
import type { ChartData } from '../../charts/types';
import { airlineName } from '../../globe/airlines';
import { chartOf, chartsFor, isPathChart, isRowChart, latBand, pathCount, peekOf, pickedMarks, pickedPathMarks, pickIn, pickPaths, stepRange, yearsChart } from '../../globe/chartList';
import type { AnyChart, ChartCount, ChartId, Only, PathChart } from '../../globe/charts';
import { valuesNow } from '../../globe/choropleth';
import { clearCounts, handOut, sameCount, useChartCounts } from '../../globe/countsHand';
import { NO_FILTER, type AreaFilter } from '../../globe/data';
import { globeData } from '../../globe/dataClient';
import { clearArea, dataFromDataset, setBand } from '../../globe/layerActions';
import { useGlobeLayers, type LayerState, type Peek } from '../../globe/layerStore';
import { useStory } from '../../globe/storyStore';
import type { TrackCounts } from '../../globe/tracks';
import { useGlobeUnits } from '../../globe/unitsStore';
import { num, t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { useBar } from '../../volumes/signs/bar';
import { BarFrame, Card } from '../chartsBar/ChartsBar';
import { usePopover, useShut } from '../docks/TimeParts';
import { Icon } from '../shell/Icon';
import { chartTitle, filterText, rangeText, wordsText } from './chartWords';
import { useRegions } from './GlobeCountries';
import { measureText } from './GlobeData';
import { useValueText } from './GlobeValues';

/**
 * Charts of what is on the World map, in the same bar as on the other tabs,
 * linked with the map both ways: pointing at a mark shows only its rows on
 * the map, a click or a dragged range keeps that, and a country, an area, a
 * column or a unit picked on the map is what the charts are of. The numbers
 * are counted in the data worker over the rows themselves (`globe/charts.ts`).
 */

/** Height of a card's chart, px: the bar's own. */
const H = 132;
/** How long the pointer rests on a mark before the map follows, ms. */
const REST = 160;

const { set, togglePick, patchCharts, patchTrackFilter } = useGlobeLayers.getState();

/** Some parts of the map's state: what moves with the pointer all the time is not among them. */
const useParts = <K extends keyof LayerState>(...keys: K[]): Pick<LayerState, K> => useGlobeLayers(useShallow((s) => Object.fromEntries(keys.map((k) => [k, s[k]])) as Pick<LayerState, K>));

/** Whether there is anything to make charts of. */
function useChartable(): boolean {
  const rows = useGlobeLayers((s) => !!s.data || !!s.values);
  const recording = useGlobeUnits((s) => s.recording !== null);
  const told = useStory((s) => s.at !== null);
  return (rows || recording) && !told;
}

export function GlobeChartsButton() {
  useLang();
  const open = useBar((s) => s.open);
  if (!useChartable()) return null;
  return (
    <button type="button" className={open ? 'on' : ''} aria-pressed={open} title={t('globe.charts.buttonTitle')} data-usage="globe:charts" data-testid="globe-charts-button" onClick={() => useBar.setState({ open: !open })}>
      {t('chartsBar.title')}
    </button>
  );
}

export function GlobeCharts() {
  useLang();
  const open = useBar((s) => s.open);
  return useChartable() && open ? <Bar /> : null;
}

/** The recording's rows, taken over for the charts when nothing else is on the map. */
function useRecordingRows(): void {
  const none = useGlobeLayers((s) => !s.data && !s.values && !s.busy && !s.error);
  const recording = useGlobeUnits((s) => s.recording);
  useEffect(() => {
    const d = useStore.getState().dataset;
    if (none && recording && d) void dataFromDataset(d, { fly: false, hidden: true });
  }, [none, recording]);
}

/** The unit picked on the map, as a part of the rows; null when none is, or the rows are not the recording's. */
function useUnit(): { category: number; value: number; name: string } | null {
  const picked = useGlobeUnits((s) => s.picked);
  const from = useGlobeLayers((s) => s.from);
  const data = useGlobeLayers((s) => s.data);
  return useMemo(() => {
    const category = from && picked !== null ? (data?.categories.findIndex((c) => c.is === 'who') ?? -1) : -1;
    return category < 0 ? null : { category, value: picked!, name: data!.categories[category].labels[picked!] ?? '' };
  }, [picked, from, data]);
}

/** The charts' numbers, counted again whenever what is counted changed; the cards take theirs from `useChartCounts`. */
function useCounts(ids: AnyChart[], only: Only | null): void {
  const data = useGlobeLayers((s) => s.data);
  // New after every change of the filter, the measure or the rows: the worker counts by them then.
  const totals = useGlobeLayers((s) => s.totals);
  const region = useGlobeLayers((s) => s.countries.set);
  const rows = ids.filter(isRowChart).join();
  const cell = only && 'key' in only ? `${only.order} ${only.key}` : only ? `${only.category}:${only.value}` : '';
  useEffect(() => clearCounts, [data, region]);
  useEffect(() => {
    if (!data || !totals || !rows) return;
    let gone = false;
    const { height, charts } = useGlobeLayers.getState();
    // While the pointer rests on a mark the other charts' bars stay where they are.
    const keep = (id: ChartId) => {
      const c = charts.peek ? useChartCounts.getState().of.get(id) : undefined;
      return c?.kind === 'bars' ? c.index : undefined;
    };
    const want = (rows.split(',') as ChartId[]).map((id) => ({ id, keep: keep(id) }));
    void globeData
      .latest('charts', 'charts', { want, column: height.kind === 'count' ? -1 : height.column, by: height.kind, set: region, only })
      .then((a) => a && !gone && handOut(a))
      .catch(() => undefined);
    return () => void (gone = true);
    // `only` as its words: a new object of the same part asks nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, totals, rows, region, cell]);
}

function usePathCounts(on: boolean): TrackCounts | null {
  const tracks = useGlobeLayers((s) => s.tracks);
  const filter = useGlobeLayers((s) => s.trackFilter);
  const gap = useGlobeLayers((s) => s.gap);
  const totals = useGlobeLayers((s) => s.totals);
  const area = JSON.stringify(totals?.filter ?? null);
  const [counts, setCounts] = useState<TrackCounts | null>(null);
  useEffect(() => {
    if (!on || !tracks) return setCounts(null);
    let gone = false;
    void globeData
      .latest('trackCounts', 'trackCounts', { filter, gap })
      .then((a) => a && !gone && setCounts(a))
      .catch(() => undefined);
    return () => void (gone = true);
  }, [on, tracks, filter, gap, area]);
  return counts;
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** The mark under the pointer: the map follows once it rested there. */
function pointAt(peek: Peek | null): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const { charts, patchCharts } = useGlobeLayers.getState();
  if (!peek) {
    if (charts.peek) patchCharts({ peek: null });
    return;
  }
  timer = setTimeout(() => useGlobeLayers.getState().patchCharts({ peek }), REST);
}

/** Keeps marks `from` to `to` of a chart of rows as a filter (or lets them go). */
function pick(c: ChartCount, from: number, to = from): void {
  pointAt(null);
  const s = useGlobeLayers.getState();
  if (c.id === 'region') {
    if (c.kind !== 'bars') return;
    s.togglePick(c.keys[from]);
    return s.set({ onlyPicked: true });
  }
  if (c.id === 'lat') {
    if (c.kind !== 'steps') return;
    const now = latBand(...stepRange(c, from, to));
    const again = s.lat && Math.abs(s.lat[0] - now[0]) < 1e-6 && Math.abs(s.lat[1] - now[1]) < 1e-6;
    return setBand(again ? null : now);
  }
  const filters = pickIn(c, s.charts.filters, from, to);
  s.patchCharts({ filters });
  // A stretch of time picked: the recording goes there too.
  const time = c.id === 'time' ? filters.find((f) => f.id === 'time') : undefined;
  const u = useGlobeUnits.getState();
  if (time && 'lo' in time && s.from && u.recording) u.set({ at: Math.max(u.recording.from, Math.min(u.recording.to, time.lo)), playing: false });
}

function Bar() {
  const { data, tracks, table, values, busy, mode, grid, countries } = useParts('data', 'tracks', 'table', 'values', 'busy', 'mode', 'grid', 'countries');
  const list = useGlobeLayers((s) => s.charts.list);
  const cell = useGlobeLayers((s) => s.charts.cell);
  useRecordingRows();
  const unit = useUnit();
  const { all, first } = useMemo(() => chartsFor({ data, tracks, table, values: !!values }), [data, tracks, table, values]);
  const ids = (list ?? first).filter((id) => all.includes(id));
  const only: Only | null = unit ?? cell;
  useCounts(ids, only);
  const paths = usePathCounts(ids.some(isPathChart));
  // What was pointed at goes with the bar.
  useEffect(() => () => pointAt(null), []);
  const rest = all.filter((id) => !ids.includes(id));
  // One function for all cards, for good: a card is drawn again only for what is its own.
  const shown = useRef(ids);
  shown.current = ids;
  const out = useCallback((id: AnyChart) => patchCharts({ list: shown.current.filter((x) => x !== id) }), []);
  const title = (id: AnyChart) => chartTitle(id, data, countries.set);
  const fixed = mode === 'paths' && !!grid && !tracks;
  const chips = useChips(unit?.name ?? null);
  return (
    <BarFrame
      says={
        busy ? (
          busy.share === null ? t('globe.data.reading', { name: busy.name }) : t('globe.data.readingShare', { name: busy.name, share: num(busy.share * 100) })
        ) : chips.length ? (
          <span className="globe-chips">
            {chips.map((c) => (
              <button key={c.key} type="button" title={t('globe.charts.letGo')} data-testid="globe-chip" onClick={c.off}>
                {c.text} <span aria-hidden="true">×</span>
              </button>
            ))}
            {fixed && <span className="bad">{t('globe.charts.pictureFixed')}</span>}
          </span>
        ) : (
          t('globe.charts.hint')
        )
      }
      more={
        <>
          {chips.length > 1 && (
            <button type="button" className="ghost" data-testid="globe-charts-all" onClick={() => (clearArea(), chips.forEach((c) => c.off()))}>
              {t('globe.charts.everything')}
            </button>
          )}
          {rest.length > 0 && (
            <select className="globe-chart-add" value="" aria-label={t('globe.charts.add')} title={t('globe.charts.add')} data-testid="globe-chart-add" onChange={(e) => patchCharts({ list: [...ids, e.target.value as AnyChart] })}>
              <option value="">{t('chartsBar.add')}</option>
              {rest.map((id) => (
                <option key={id} value={id}>
                  {title(id)}
                </option>
              ))}
            </select>
          )}
        </>
      }
    >
      {ids.map((id) => {
        if (id === 'values') return <ValuesCard key={id} out={out} />;
        if (id === 'years') return <YearsCard key={id} out={out} />;
        if (isPathChart(id)) return <PathCard key={id} id={id} counts={paths} title={title(id)} out={out} />;
        return <RowsCard key={id} id={id as ChartId} title={title(id)} out={out} />;
      })}
      {!ids.length && !busy && <p className="hint">{t(data || values ? 'globe.charts.none' : 'globe.charts.noRows')}</p>}
    </BarFrame>
  );
}

/** All that is picked and left to see, each to be let go again. */
function useChips(unit: string | null): Array<{ key: string; text: string; off: () => void }> {
  const { data, trackFilter: f, lat, countries, picked, onlyPicked, tracks } = useParts('data', 'trackFilter', 'lat', 'countries', 'picked', 'onlyPicked', 'tracks');
  const cell = useGlobeLayers((s) => s.charts.cell);
  const filters = useGlobeLayers((s) => s.charts.filters);
  const regions = useRegions(countries.set, picked.length > 0);
  const out: Array<{ key: string; text: string; off: () => void }> = [];
  if (unit !== null) out.push({ key: 'unit', text: t('globe.charts.onlyUnit', { name: unit }), off: () => useGlobeUnits.getState().set({ picked: null, follow: false }) });
  if (cell) out.push({ key: 'cell', text: t('globe.charts.onlyCell'), off: () => patchCharts({ cell: null }) });
  if (onlyPicked && picked.length) out.push({ key: 'region', text: wordsText(chartTitle('region', data, countries.set), picked.map((id) => regions?.find((r) => r.id === id)?.name ?? id)), off: () => set({ picked: [] }) });
  if (lat) out.push({ key: 'lat', text: rangeText('lat', lat[0], lat[1], data), off: () => setBand(null) });
  for (const v of filters) out.push({ key: v.id, text: filterText(v, data), off: () => patchCharts({ filters: useGlobeLayers.getState().charts.filters.filter((x) => x.id !== v.id) }) });
  if (tracks?.places) {
    if (f.airlines.length) out.push({ key: 'airline', text: wordsText(chartTitle('pathAirline', data, ''), f.airlines.map((a) => airlineName(a))), off: () => patchTrackFilter({ airlines: [] }) });
    if (f.types.length) out.push({ key: 'type', text: wordsText(chartTitle('pathType', data, ''), f.types), off: () => patchTrackFilter({ types: [] }) });
    if (f.hours) out.push({ key: 'hours', text: rangeText('pathHour', f.hours[0], f.hours[1], data), off: () => patchTrackFilter({ hours: null }) });
    if (f.alt) out.push({ key: 'height', text: rangeText('pathHeight', f.alt[0] <= -1000 ? -Infinity : f.alt[0], f.alt[1] >= 1e6 ? Infinity : f.alt[1], data), off: () => patchTrackFilter({ alt: null }) });
  }
  return out;
}

/** Each chart's colours, kept while the viewer runs. */
const colours = new Map<string, Map<string, number>>();
const coloursOf = (id: string) => {
  let m = colours.get(id);
  if (!m) colours.set(id, (m = new Map()));
  return m;
};

/** A card with its menu: as a table, or taken out. */
function ChartCard({ id, title, note, out, children }: { id: AnyChart; title: string; note?: string; out: (id: AnyChart) => void; children: (w: number, table: boolean) => ReactNode }) {
  const [menu, setMenu] = useState(false);
  const [table, setTable] = useState(false);
  const close = useShut(setMenu);
  const box = usePopover('globe-charts-more', menu, close);
  return (
    <Card
      id={id}
      title={title}
      note={note}
      tools={
        <span className="cb-tools" ref={box}>
          <button type="button" className="ghost icon-btn" aria-expanded={menu} aria-label={t('chartsBar.menu')} title={t('chartsBar.menu')} onClick={() => setMenu(!menu)}>
            <Icon name="more" />
          </button>
          {menu && (
            <span className="cb-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => (setTable(!table), close())}>
                {t(table ? 'chartsBar.asChart' : 'chartsBar.asTable')}
              </button>
              <button type="button" role="menuitem" onClick={() => (close(), out(id))}>
                {t('globe.charts.takeOut')}
              </button>
            </span>
          )}
        </span>
      }
    >
      {(w) => children(w, table)}
    </Card>
  );
}

const Wait = () => <div className="cb-wait">{t('charts.sign.counting')}</div>;

const RowsCard = memo(function RowsCard({ id, title, out }: { id: ChartId; title: string; out: (id: AnyChart) => void }) {
  const count = useChartCounts((s) => s.of.get(id));
  const data = useGlobeLayers((s) => s.data)!;
  const height = useGlobeLayers((s) => s.height);
  const region = useGlobeLayers((s) => s.countries.set);
  const all = useGlobeLayers((s) => s.totals?.all);
  const unitless = useGlobeLayers((s) => (s.grid ? s.grid.unitless : !!s.data?.unitless));
  const filter = useFilter();
  // The country under the pointer on the map is bright here too.
  const hovered = useGlobeLayers((s) => (id !== 'region' ? null : (s.hover?.region ?? s.hover?.country ?? null)));
  const regions = useRegions(region, id === 'region');
  const value = measureText(height, data.columns);
  const whole = unitless && all ? (height.kind === 'count' ? all.rows : height.kind === 'max' || height.kind === 'avg' ? all.max : all.sum) : null;
  const d = useMemo(() => {
    if (!count) return null;
    const names = id === 'region' ? new Map(regions?.map((r) => [r.id, r.name])) : null;
    return chartOf(count, { measure: height.kind, whole, date: (data.time?.[0] ?? 0) > 1e8 }, { value, axis: id === 'time' || id === 'alt' || id === 'lat' ? t(`globe.charts.axis.${id}`) : title, name: (c, i) => names?.get(c.keys[i]) ?? c.keys[i] });
  }, [count, id, regions, height, whole, data, value, title]);
  const focus = useMemo(() => {
    const on = count && pickedMarks(count, filter, hovered);
    return on ? (_: number, g: number) => on(g) : null;
  }, [count, filter, hovered]);
  const top = count?.kind === 'bars' && count.others > 0 ? t('globe.charts.top', { n: count.index.length, all: num(count.index.length + count.others) }) : '';
  return (
    <ChartCard id={id} title={title} note={[value, top].filter(Boolean).join(' · ')} out={out}>
      {(w, table) => {
        if (!count || !d) return <Wait />;
        const props = { data: d, width: w, height: H, table, focus, colorMemory: coloursOf(id), onHover: (e: { key: string } | null) => pointAt(e ? peekOf(count, d.groups.findIndex((g) => g.key === e.key)) : null), onPick: (_: unknown, hit: { g: number }) => pick(count, hit.g), onRange: count.kind === 'steps' ? (a: number, b: number) => pick(count, a, b) : undefined };
        return id === 'time' ? <WithNow {...props} /> : <ChartView {...props} />;
      }}
    </ChartCard>
  );
});

/** What is filtered now, without what the pointer only rests on. */
function useFilter(): AreaFilter {
  const picked = useGlobeLayers((s) => s.picked);
  const only = useGlobeLayers((s) => s.onlyPicked);
  const lat = useGlobeLayers((s) => s.lat);
  const values = useGlobeLayers((s) => s.charts.filters);
  return useMemo(() => ({ ...NO_FILTER, regions: only ? picked : [], lat, values }), [picked, only, lat, values]);
}

/** With a hairline where the recording's or the paths' clock is. */
function WithNow(props: Parameters<typeof ChartView>[0]) {
  const own = useGlobeLayers((s) => s.from !== null);
  const at = useGlobeUnits((s) => (s.on && s.recording ? s.at : null));
  const replay = useGlobeLayers((s) => s.replay?.at ?? null);
  return <ChartView {...props} now={replay ?? (own ? at : null)} />;
}

const PathCard = memo(function PathCard({ id, counts, title, out }: { id: PathChart; counts: TrackCounts | null; title: string; out: (id: AnyChart) => void }) {
  const f = useGlobeLayers((s) => s.trackFilter);
  const value = t(id === 'pathType' || id === 'pathAirline' ? 'globe.charts.flights' : 'globe.charts.km');
  const last = useRef<ReturnType<typeof pathCount> | null>(null);
  const count = useMemo(() => {
    const c = counts && pathCount(id, counts, id === 'pathType' ? f.types : id === 'pathAirline' ? f.airlines : []);
    // The same numbers stay the same object: the chart is not drawn again.
    return (last.current = sameCount(last.current, c) ? last.current : c);
  }, [id, counts, f]);
  const d = useMemo(() => count && chartOf(count, { measure: 'count', whole: null, date: false }, { value, axis: t(id === 'pathHour' ? 'globe.charts.axis.hour' : 'globe.charts.axis.alt'), name: (c, i) => (id === 'pathAirline' ? airlineName(c.keys[i]) : c.keys[i]) }), [id, count, value]);
  const focus = useMemo(() => {
    const on = count && pickedPathMarks(id, count, f);
    return on ? (_: number, g: number) => on(g) : null;
  }, [id, count, f]);
  const change = (a: number, b?: number) => count && patchTrackFilter(pickPaths(id, count, f, a, b));
  const top = count?.kind === 'bars' && count.others > 0 ? t('globe.charts.top', { n: count.index.length, all: num(count.index.length + count.others) }) : '';
  return (
    <ChartCard id={id} title={title} note={[value, top].filter(Boolean).join(' · ')} out={out}>
      {(w, table) => (d ? <ChartView data={d} width={w} height={H} table={table} focus={focus} colorMemory={coloursOf(id)} onPick={(_, hit) => change(hit.g)} onRange={count?.kind === 'steps' ? change : undefined} /> : <Wait />)}
    </ChartCard>
  );
});

/** The regions with the highest values the map is coloured by, and those picked. */
const ValuesCard = memo(function ValuesCard({ out }: { out: (id: AnyChart) => void }) {
  const s = useParts('values', 'table', 'shapes', 'rowsBy', 'regions', 'picked', 'countries');
  const text = useValueText();
  const v = valuesNow(s);
  const regions = useRegions(s.countries.set, true);
  const list = useMemo(() => {
    if (!v) return [];
    const top = [...v.of].sort((a, b) => b[1] - a[1]);
    const shown = top.slice(0, 8);
    for (const p of s.picked) if (!shown.some(([id]) => id === p) && v.of.has(p)) shown.push([p, v.of.get(p)!]);
    return shown;
  }, [v, s.picked]);
  const d = useMemo((): ChartData => {
    const names = new Map(regions?.map((r) => [r.id, r.name]));
    const values = [list.map((x) => x[1])];
    return { kind: 'bar', series: [{ key: 'rows', label: text }], groups: list.map(([id], i) => ({ key: id, label: names.get(id) ?? id, filter: { kind: 'category', column: 'values', index: i } })), values, format: values[0].some((x) => Math.abs(x) >= 1000) ? 'int' : 'dec', valueLabel: text, rows: list.length };
  }, [list, regions, text]);
  const focus = s.picked.length ? (_: number, g: number) => s.picked.includes(list[g]?.[0]) : null;
  return (
    <ChartCard id="values" title={text} note={v ? t('globe.charts.top', { n: list.length, all: num(v.of.size) }) : ''} out={out}>
      {(w, table) => <ChartView data={d} width={w} height={H} table={table} focus={focus} colorMemory={coloursOf('values')} onHover={(e) => pointAt(e ? { id: 'region', region: e.key } : null)} onPick={(e) => (pointAt(null), togglePick(e.key))} />}
    </ChartCard>
  );
});

/** The table's value over its times: of the picked regions, else of the highest five. A click goes to that time. */
const YearsCard = memo(function YearsCard({ out }: { out: (id: AnyChart) => void }) {
  const s = useParts('values', 'table', 'shapes', 'rowsBy', 'regions', 'picked', 'countries');
  const { table, values: look, picked } = s;
  const v = valuesNow(s);
  const regions = useRegions(s.countries.set, true);
  const ids = useMemo(() => (picked.length ? picked.slice(0, 8) : [...(v?.of ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0])), [picked, v]);
  const name = table?.columns[look?.column ?? 0] ?? '';
  const d = useMemo(() => {
    if (!table || !look) return null;
    const names = new Map(regions?.map((r) => [r.id, r.name]));
    return yearsChart(table, look.column, ids.map((id) => ({ id, name: names.get(id) ?? id })), { value: name, axis: t('globe.charts.years') });
  }, [table, look, ids, regions, name]);
  if (!d || !look) return null;
  return (
    <ChartCard id="years" title={t('globe.charts.years')} note={name} out={out}>
      {(w, table) => <ChartView data={d} width={w} height={H} table={table} now={look.time + 0.5} colorMemory={coloursOf('years')} onPick={(_, hit) => set({ values: { ...look, time: hit.g } })} />}
    </ChartCard>
  );
});

