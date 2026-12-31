/**
 * What the World map's controls do: open a file, take the loaded data, count
 * an area again. The work is done in the data worker (`dataHost.ts`); here is
 * who asks and what the store says meanwhile.
 */

import { lang, t } from '../i18n';
import type { Dataset } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import { VALUE_LOOK, type ValueLook } from './choropleth';
import { isFiltered, type SetId } from './data';
import { globeData } from './dataClient';
import { downloadBlob } from '../volumes/export';
import { BANDS, isDay } from './days';
import { GAP_LIMIT, type LoadResult, type PlacesMeta } from './dataHost';
import { showHeat } from './heatActions';
import { areaFilter, NO_CHARTS, REPLAY_SPEEDS, useGlobeLayers, type Compare, type DataMode } from './layerStore';
import { E7, type PlaceCategory } from './places';
import { useGlobeStore } from './store';
import { areTraces } from './tracesRead';
import { EVERY_TRACK } from './tracks';

const get = () => useGlobeLayers.getState();
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

/** Rows of the loaded data read between pauses. */
const ROWS_PER_SLICE = 100_000;
/** Most rows, and most values of number columns, taken over from the loaded data. */
const MAX_ROWS = 60_000_000;
const MAX_VALUES = 120_000_000;

let run = 0;

globeData.onProgress = (share, name) => {
  if (get().busy) get().set({ busy: { share, name: name || get().busy!.name } });
};
globeData.onRestart = () => {
  // The worker ran out of memory: its rows are gone, and the view says so instead of showing old columns.
  run++;
  useGlobeStore.getState().setHeat(null);
  get().set({ data: null, from: null, charts: NO_CHARTS, tracks: null, days: null, bands: null, grid: null, replay: null, table: null, shapes: null, busy: null, totals: null, scale: null, hover: null, error: t('globe.heat.error.tooLarge') });
};

/** The names, codes and areas of a set, in the current language. */
export async function needRegions(set: SetId): Promise<void> {
  const list = await globeData.ask('regions', { set, lang: lang() }).catch(() => null);
  if (list) get().set({ regions: { ...get().regions, [set]: list } });
}

/** Hands the area to count to the worker and takes the totals back; `after` runs once the worker counts by it. */
export async function syncFilter(after?: () => void): Promise<void> {
  const s = get();
  if (!s.data) return;
  const filter = areaFilter(s);
  const a = await globeData.latest('filter', 'filter', { filter, column: s.height.kind === 'count' ? -1 : s.height.column }).catch(() => null);
  if (!a) return;
  get().set({ totals: { kept: a.kept, all: a.all, filter } });
  after?.();
}

/** Flies to where the rows are, from high enough to see them all. */
export function flyToBox([s, w, n, e]: PlacesMeta['box']): void {
  if (e - w > 200) return useGlobeStore.getState().flyTo(Math.max(-35, Math.min(35, (s + n) / 2)), (w + e) / 2, 18_000_000);
  const mid = (s + n) / 2;
  const span = Math.max((n - s) * 111_320, (e - w) * 111_320 * Math.cos((mid * Math.PI) / 180));
  useGlobeStore.getState().flyTo(mid, (w + e) / 2, Math.max(2_000, Math.min(20_000_000, span * 1.6)));
}

/** The best first picture of new rows: a column that weighs them, else how many there are. */
function firstHeight(m: PlacesMeta) {
  if (m.weight >= 0) return { kind: 'sum' as const, column: m.weight };
  return { kind: 'count' as const, column: 0 };
}

function take(r: LoadResult, fly: boolean, hidden: boolean, own: number): void {
  if (r.kind === 'error') return get().set({ busy: null, error: t(`globe.heat.error.${r.error}`, { detail: r.detail ?? '' }) });
  if (r.kind === 'regions') {
    if (!r.rows.length) return get().set({ busy: null, error: t('globe.values.noneKnown', { names: r.unknown.slice(0, 5).join(', ') }) });
    const values = { ...VALUE_LOOK, source: 'table' as const, column: r.columns.findIndex((_, i) => r.rows.some((x) => x.values[i] === x.values[i])), time: Math.max(0, r.times.length - 1) };
    get().set({ busy: null, error: null, table: r, values: { ...values, column: Math.max(0, values.column) }, countries: { ...get().countries, show: true, set: r.set }, picked: get().countries.set === r.set ? get().picked : [] });
    void needRegions(r.set);
    return;
  }
  if (r.kind === 'shapes') {
    const regions = { ...get().regions };
    delete regions.file;
    get().set({ busy: null, error: null, shapes: r, loads: { ...get().loads, shapes: own }, regions, picked: [], values: r.columns.length ? { ...VALUE_LOOK, source: 'shapes' as const } : null, countries: { ...get().countries, show: true, set: 'file' } });
    return;
  }
  if (r.kind === 'tracks') {
    const p = r.places!;
    get().set({ busy: null, error: r.cut.length ? t('globe.paths.cut', { names: r.cut.join(', ') }) : null, data: p, from: null, loads: { ...get().loads, data: own }, charts: NO_CHARTS, tracks: r, days: null, bands: null, grid: null, trackFilter: EVERY_TRACK, replay: null, gap: GAP_LIMIT, height: { kind: 'sum', column: 0 }, colour: null, order: null, scale: null, hover: null, totals: null, mode: 'paths', spots: false });
    useGlobeStore.getState().setHeat(null);
    if (fly) flyToBox(p.box);
    return;
  }
  const heat = r.heat;
  // The spots' copy is the heat's; the meta stays small.
  const { tracks = null, grid = null, days = null, ...rest } = r;
  const data: PlacesMeta = { ...rest, heat: null };
  const gridded = r.order !== null || r.sourceCells !== null;
  const kept = get().mode;
  const mode: DataMode = hidden ? 'none' : grid?.unitless || days ? 'paths' : !heat || gridded ? 'columns' : kept === 'paths' && !tracks ? 'spots' : kept;
  get().set({ busy: null, error: null, data, from: null, loads: { ...get().loads, data: own }, charts: NO_CHARTS, tracks, days, bands: null, grid, trackFilter: EVERY_TRACK, replay: null, gap: GAP_LIMIT, height: firstHeight(r), colour: null, order: null, scale: null, hover: null, totals: null, mode, spots: !!heat });
  if (heat) showHeat(heat, mode === 'spots');
  else useGlobeStore.getState().setHeat(null);
  if (fly) flyToBox(r.box);
}

/** Runs one load at a time; a newer one wins. */
async function load(name: string, ask: () => Promise<LoadResult | null>, fly = true, hidden = false, shipped = false): Promise<void> {
  const mine = ++run;
  get().set({ busy: { share: null, name }, error: null });
  try {
    const r = await ask();
    if (mine !== run) return;
    if (r) take(r, fly, hidden, shipped ? 0 : mine);
    else get().set({ busy: null });
  } catch (err) {
    if (mine === run) get().set({ busy: null, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Opens a table, GeoJSON or raster file on the World map. */
export const loadGlobeFile = (file: File): Promise<void> => loadGlobeFiles([file]);

/** Opens what was picked or dropped: aircraft traces together (a day comes in parts), else the first file. */
export function loadGlobeFiles(files: File[]): Promise<void> {
  if (!files.length) return Promise.resolve();
  const words = { km: t('globe.paths.km'), hours: t('globe.paths.hours') };
  const days = files.filter((f) => isDay(f.name));
  if (days.length) return load(days[0].name, () => globeData.ask('days', { files: days, words }));
  if (areTraces(files)) return load(files[0].name, () => globeData.ask('traces', { files, words }));
  return load(files[0].name, () => globeData.ask('file', { file: files[0], lang: lang() }));
}

/** The shipped example: the people of the world. */
export const loadPeople = (fly = true): Promise<void> => load(t('globe.data.people'), () => globeData.ask('sample', {}), fly, false, true);

/** The loaded data's rows, each at its place through the geographic reference, with its columns; `hidden`: only for the charts, not on the map. */
export async function dataFromDataset(d: Dataset, { fly = true, hidden = false } = {}): Promise<void> {
  await load(d.name, async () => {
    const frame = geoFrame(d);
    if (!frame) return { kind: 'error', error: 'place' };
    if (d.count > MAX_ROWS) return { kind: 'error', error: 'tooLarge' };
    const mine = run;
    const numbers = d.attrs.filter((a) => a.kind !== 'category').slice(0, Math.max(1, Math.floor(MAX_VALUES / Math.max(1, d.count))));
    const lat = new Int32Array(d.count);
    const lon = new Int32Array(d.count);
    const alt = new Float32Array(d.count);
    const columns = numbers.map((a) => ({ name: a.name, data: new Float64Array(d.count) }));
    let n = 0;
    for (let r = 0; r < d.count; r++) {
      if (r && r % ROWS_PER_SLICE === 0) {
        get().set({ busy: { share: r / d.count, name: d.name } });
        await pause();
        if (mine !== run) return null;
      }
      const [la, lo, h] = frame.latLon(d.px[r], d.py[r], d.pz[r]);
      if (!(la >= -90 && la <= 90) || !Number.isFinite(lo)) continue;
      lat[n] = Math.round(la * E7);
      lon[n] = Math.round((((((lo + 180) % 360) + 360) % 360) - 180) * E7);
      alt[n] = h;
      for (let k = 0; k < columns.length; k++) columns[k].data[n] = numbers[k].data[r];
      n++;
    }
    if (!n) return { kind: 'error', error: 'noRows' };
    const cut = n < d.count;
    const cats = wordsOf(d);
    const args = {
      name: d.name,
      lat: cut ? lat.slice(0, n) : lat,
      lon: cut ? lon.slice(0, n) : lon,
      alt: cut ? alt.slice(0, n) : alt,
      columns: cut ? columns.map((c) => ({ name: c.name, data: c.data.slice(0, n) })) : columns,
      categories: cats.map((c) => ({ ...c, of: new Int32Array(n) })),
      time: d.time ? new Float64Array(n) : undefined,
      who: undefined as Int32Array | undefined,
      rows: d.count,
      skipped: d.count - n,
    };
    // The same rows again, for their words and times: apart from the places, whose arrays are cut first.
    let o = 0;
    for (let r = 0; r < d.count; r++) {
      if (r && r % ROWS_PER_SLICE === 0) {
        await pause();
        if (mine !== run) return null;
      }
      if (cut) {
        const [la, lo] = frame.latLon(d.px[r], d.py[r], d.pz[r]);
        if (!(la >= -90 && la <= 90) || !Number.isFinite(lo)) continue;
      }
      for (let k = 0; k < cats.length; k++) {
        const v = cats[k].of[r];
        args.categories[k].of[o] = v < cats[k].labels.length ? v : -1;
      }
      if (args.time) args.time[o] = d.time![r];
      o++;
    }
    // Whose rows they are and when: paths beside the spots and columns.
    let path: { who: Int32Array; names: string[]; time: Float64Array } | null = null;
    if (d.time && d.personId && d.personLabels.length) {
      const who = new Int32Array(n);
      const time = new Float64Array(n);
      const keys = new Map<number, number>();
      const names: string[] = [];
      const people = d.personLabels.length;
      let o = 0;
      for (let r = 0; r < d.count; r++) {
        const [la, lo] = cut ? frame.latLon(d.px[r], d.py[r], d.pz[r]) : [0, 0];
        if (cut && (!(la >= -90 && la <= 90) || !Number.isFinite(lo))) continue;
        // One name in two matches is two paths.
        const key = d.personId[r] + (d.sessionId ? d.sessionId[r] * people : 0);
        let i = keys.get(key);
        if (i === undefined) {
          keys.set(key, (i = names.length));
          names.push(d.personLabels[d.personId[r]] ?? '');
        }
        who[o] = i;
        time[o++] = d.time[r];
      }
      if (n >= names.length * 3) {
        path = { who, names, time };
        args.who = who;
      }
    }
    const rows = await globeData.ask('rows', args, path ? [] : [args.lat.buffer, args.lon.buffer, args.alt.buffer, ...args.columns.map((c) => c.data.buffer)]);
    if (path && rows.kind === 'places') rows.tracks = (await globeData.ask('tracks', { name: d.name, lat: args.lat, lon: args.lon, alt: args.alt, ...path }).catch(() => null)) ?? undefined;
    return rows;
  }, fly, hidden);
  if (get().data?.name === d.name && !get().busy && !get().error) get().set({ from: d });
}

/** Most labels a column of words may have to be worth taking over; those of units always are. */
const MAX_LABELS = 20_000;

/** The loaded data's columns of words: its sides, whose rows they are, and its own. */
function wordsOf(d: Dataset): Array<Omit<PlaceCategory, 'of'> & { of: ArrayLike<number> }> {
  const out: Array<Omit<PlaceCategory, 'of'> & { of: ArrayLike<number> }> = [];
  if (d.teamId && d.teamLabels.length > 1) out.push({ name: t('globe.charts.team'), labels: d.teamLabels, of: d.teamId, is: 'team' });
  if (d.personId && d.personLabels.length) out.push({ name: t('globe.charts.who'), labels: d.personLabels, of: d.personId, is: 'who' });
  for (const a of d.attrs) if (a.kind === 'category' && a.categories && a.categories.length > 1 && a.categories.length <= MAX_LABELS) out.push({ name: a.name, labels: a.categories, of: a.data });
  return out.slice(0, 12);
}

/** Takes the rows off the map again; countries and the look stay. */
export function clearGlobeData(): void {
  run++;
  void globeData.ask('clear', {}).catch(() => undefined);
  useGlobeStore.getState().setHeat(null);
  get().set({ data: null, from: null, charts: NO_CHARTS, tracks: null, days: null, bands: null, grid: null, replay: null, table: null, values: get().values?.source === 'shapes' ? get().values : null, rowsBy: null, totals: null, scale: null, hover: null, busy: null, error: null });
}

/** Spots, columns or neither. */
export function setMode(mode: DataMode): void {
  get().set({ mode, hover: null });
  useGlobeStore.getState().patchHeat({ visible: mode === 'spots' });
}

/** Counting everything again. */
export function clearArea(): void {
  get().set({ picked: [], lat: null, lon: null, ring: null, drawing: null, charts: { ...get().charts, filters: [], peek: null, cell: null } });
}

/** Colours the countries by something, or by nothing. */
export function colourBy(p: Partial<ValueLook> | null): void {
  const s = get();
  if (!p) return s.set({ values: null });
  const values: ValueLook = { ...(s.values ?? VALUE_LOOK), ...p };
  const set: SetId = values.source === 'table' ? (s.table?.set ?? 'countries') : values.source === 'shapes' ? 'file' : s.countries.set;
  s.set({ values, countries: { ...s.countries, show: true, set }, picked: set === s.countries.set ? s.picked : [] });
  if (values.per === 'area' && !s.regions[set]) void needRegions(set);
}

/** Counts the rows per country again when they, the measure or the shapes changed. */
export async function syncRowsBy(): Promise<void> {
  const { data, height, countries, values } = get();
  if (!data || values?.source !== 'rows') return;
  const set = countries.set;
  const a = await globeData.latest('byRegion', 'byRegion', { set, column: height.kind === 'count' ? -1 : height.column, all: true }).catch(() => null);
  if (a) get().set({ rowsBy: { set, ...a, measure: height } });
}

export const areaPicked = () => isFiltered(areaFilter(get()));

/** Asks for the paths' totals and columns again after their filter changed. The lines themselves follow at once (`layers.ts`). */
export async function recountPaths(): Promise<void> {
  const { tracks, trackFilter, gap, data } = get();
  if (!tracks) return;
  const a = await globeData.latest('paths', 'trackFilter', { filter: trackFilter, gap }).catch(() => null);
  if (!a || get().tracks?.info !== tracks.info) return;
  // The scale stays that of all paths: colours keep their meaning while one thing after another is filtered.
  if (a.places) get().set({ data: { ...a.places, name: data?.name ?? a.places.name } });
}

/** The raster's numbers are counted per cell (shown per area), or measured (shown as they are). */
export async function setMeasured(measured: boolean): Promise<void> {
  const a = await globeData.ask('gridLook', { measured }).catch(() => null);
  const { grid } = get();
  if (a && grid) get().set({ grid: { ...grid, ...a, measured } });
}

/** Starts the replay of the paths (or pauses it), at the first moment when it has not run yet. */
export function playPaths(playing?: boolean): void {
  const { tracks, replay } = get();
  if (!tracks) return;
  const { from, to } = tracks.info;
  if (!replay) {
    // A day in about two minutes; a match of twenty in one.
    const speed = REPLAY_SPEEDS.reduce((a, b) => (Math.abs(Math.log((to - from) / 100 / b)) < Math.abs(Math.log((to - from) / 100 / a)) ? b : a));
    get().set({ replay: { at: from, playing: playing ?? true, speed, trail: speed * 5 }, mode: 'paths' });
  } else get().set({ replay: { ...replay, at: replay.at >= to ? from : replay.at, playing: playing ?? !replay.playing } });
}

/** Counts between two parallels; null: everywhere. */
export function setBand(lat: [number, number] | null): void {
  get().set({ lat: lat && [Math.max(-90, Math.min(lat[0], lat[1])), Math.min(90, Math.max(lat[0], lat[1]))] });
}

/** The band the picked countries lie in, from their south to their north. */
export function bandOfPicked(): void {
  const { picked, regions, countries } = get();
  const of = (regions[countries.set] ?? []).filter((r) => picked.includes(r.id));
  if (!of.length) return;
  // The whole band is counted, not only the countries it was taken from.
  get().set({ onlyPicked: false });
  setBand([Math.min(...of.map((r) => r.lats[0])), Math.max(...of.map((r) => r.lats[1]))]);
}

/** Begins drawing an area on the globe: each click is a corner. */
export const startDrawing = (): void => get().set({ drawing: [], ring: null, hover: null });

/** A corner more; longitudes go on past the date line, so an area may lie across it. */
export function addCorner(lat: number, lon: number): void {
  const d = get().drawing;
  if (!d) return;
  const before = d.length ? d[d.length - 2] : lon;
  get().set({ drawing: [...d, lon + Math.round((before - lon) / 360) * 360, lat] });
}

/** Closes the area drawn (three corners or more) and counts in it; or drops it. */
export function endDrawing(keep: boolean): void {
  const d = get().drawing;
  get().set({ drawing: null, ring: keep && d && d.length >= 6 ? d : null });
}

/** Lays copies of the picked countries elsewhere, or takes them away. */
export function compareShapes(mode: Compare['mode'] | null): void {
  const { compare } = get();
  get().set({ compare: mode && { mode, at: mode === 'lat' ? {} : (compare?.at ?? {}) } });
}

/** Counts only some of the summaries' bands of height; null: all. */
export async function setBands(bands: [number, number] | null): Promise<void> {
  get().set({ bands });
  const [from, to] = bands ?? [0, BANDS.length];
  const a = await globeData.latest('bands', 'dayBands', { from, to }).catch(() => null);
  const { days, grid } = get();
  if (!a || !days || !grid) return;
  const { grid: g, days: _d, heat: _h, ...data } = a;
  // The colours keep the scale of all heights, so bands can be compared.
  get().set({ data: { ...data, heat: null }, grid: { ...g!, ranks: grid.ranks } });
}

/** The day on the map as a small summary to keep. */
export async function saveDay(): Promise<void> {
  const name = get().data?.name ?? 'day';
  get().set({ busy: { share: null, name } });
  try {
    const b = await globeData.ask('daySummary', {});
    if (b) downloadBlob(`${name}.h3dday`, new Blob([b as Uint8Array<ArrayBuffer>]));
  } finally {
    get().set({ busy: null });
  }
}
