/**
 * What the World map shows beyond the ground: the loaded rows as spots or
 * columns, countries, the area counted, and how the earth looks. The heat's
 * own settings stay in `store.ts`; the rows themselves are in the worker
 * (`dataHost.ts`).
 */

import { create } from 'zustand';
import type { Dataset } from '../state/types';
import type { AnyChart } from './charts';
import type { RowsByRegion, ValueLook } from './choropleth';
import type { ColumnLook } from './columnsGl';
import { NO_FILTER, type AreaFilter, type Measure, type SetId, type Tally, type ValueFilter } from './data';
import { GAP_LIMIT, type DaysMeta, type GridMeta, type PlacesMeta, type RegionInfo, type ShapesMeta, type TableMeta, type TracksMeta } from './dataHost';
import type { RampId } from './ramps';
import { EVERY_TRACK, type TrackFilter } from './tracks';
import { globeKeep } from './viewShare';

/** How the rows are shown; `paths` is also a raster shown as itself. */
export type DataMode = 'spots' | 'columns' | 'paths' | 'none';

/** How paths and traffic grids look. */
export interface TrafficLook {
  /** Metres a path is wide on the ground; null: to suit the data. */
  width: number | null;
  /** 0: on the ground, 1: at their real height, more: stretched. */
  height: number;
  scale: 'log' | 'rank';
  ramp: RampId;
  opacity: number;
}

/** The replay of the paths: where its clock is and how it runs. */
export interface Replay {
  /** Seconds, as the points' times (`TracksInfo.from`). */
  at: number;
  playing: boolean;
  /** Seconds of the data a second. */
  speed: number;
  /** Seconds of path drawn behind each mover; 0: every path of the data stays. */
  trail: number;
}
export const REPLAY_SPEEDS = [1, 10, 60, 300, 1200];

export type BaseLook = 'normal' | 'dark' | 'quiet';

/** What the pointer is over. */
export interface GlobeHover {
  /** Pixels from the view's top left. */
  x: number;
  y: number;
  /** The column under it. */
  cell?: { value: number; colour: number | null; rows: number; size: number; key: number };
  country?: string | null;
  near?: { name: string; km: number } | null;
  region?: string;
  /** The mover under it. */
  mover?: { leg: number; label: string; name: string; type: string } | null;
}

/** What the legend needs of the columns drawn now. */
export interface ColumnScale {
  /** Metres across. */
  size: number;
  height: [number, number];
  colour: [number, number];
  /** The cells asked for were finer than can be drawn. */
  coarser: boolean;
}

export interface CountryLook {
  show: boolean;
  set: SetId;
  /** Share of colour a picked country is filled with. */
  fill: number;
  lineWidth: number;
}

/** Copies of the picked countries laid elsewhere on the earth, at true size. */
export interface Compare {
  /** Slid along its own latitude, anywhere, or held in the middle of the view while the earth turns. */
  mode: 'lat' | 'free' | 'view';
  /** Where each copy's middle is, latitude and longitude; none yet: at home. */
  at: Record<string, [number, number]>;
}

/** What the pointer rests on in a chart: the map shows only that until it goes on. */
export type Peek = { id: 'region'; region: string } | { id: 'lat'; lat: [number, number] } | ValueFilter;

/** The charts beside the map (ui/globe/GlobeCharts.tsx). */
export interface ChartsState {
  /** The charts chosen by hand; null: those that suit the data. */
  list: AnyChart[] | null;
  /** What was picked in them. */
  filters: ValueFilter[];
  peek: Peek | null;
  /** The column picked on the map: the charts show only its rows. */
  cell: { order: number; key: number } | null;
}
export const NO_CHARTS: ChartsState = { list: null, filters: [], peek: null, cell: null };

interface Kept {
  /** How the rows are shown. */
  mode: DataMode;
  traffic: TrafficLook;
  base: BaseLook;
  atmosphere: boolean;
  names: boolean;
  look: ColumnLook;
  countries: CountryLook;
}

const DEFAULTS: Kept = {
  mode: 'spots',
  traffic: { width: null, height: 1, scale: 'log', ramp: 'traffic', opacity: 1 },
  base: 'normal',
  atmosphere: true,
  names: true,
  look: { shape: 'round', height: 12, curve: 1, width: 0.75, opacity: 1, ramp: 'sand' },
  countries: { show: false, set: 'countries', fill: 0.45, lineWidth: 1.2 },
};

const KEY = 'heat3d.globe.layers';

function load(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Kept>;
    return {
      mode: v.mode === 'columns' ? 'columns' : 'spots',
      traffic: { ...DEFAULTS.traffic, ...(v.traffic ?? {}) },
      base: v.base === 'dark' || v.base === 'quiet' ? v.base : 'normal',
      atmosphere: v.atmosphere !== false,
      names: v.names !== false,
      look: { ...DEFAULTS.look, ...(v.look ?? {}) },
      countries: { ...DEFAULTS.countries, ...(v.countries ?? {}), set: v.countries?.set === 'provinces' ? 'provinces' : 'countries' },
    };
  } catch {
    return DEFAULTS;
  }
}

export interface Totals {
  kept: Tally;
  all: Tally;
  /** The filter they are of. */
  filter: AreaFilter;
}

export interface LayerState extends Kept {
  data: PlacesMeta | null;
  /** The loaded data the rows were taken from, when they were. */
  from: Dataset | null;
  charts: ChartsState;
  /** Which load the rows and the shapes on the map came with, a number of its own each; 0: the example that comes with 3DHeat. */
  loads: { data: number; shapes: number };
  /** Paths, and how busy the cells they pass are. */
  tracks: TracksMeta | null;
  trackFilter: TrackFilter;
  /** Days of traffic from summaries, and which of their bands of height are counted (from, to: not including it). */
  days: DaysMeta | null;
  bands: [number, number] | null;
  /** The raster the rows came from, shown as itself in the same mode as paths. */
  grid: GridMeta | null;
  /** Seconds without a position a path is still drawn over. */
  gap: number;
  /** Null: the paths of the whole time at once. */
  replay: Replay | null;
  table: TableMeta | null;
  shapes: ShapesMeta | null;
  /** Countries coloured by a value; null: not. */
  values: ValueLook | null;
  compare: Compare | null;
  /** An area is being drawn: its corners so far. */
  drawing: number[] | null;
  /** The rows counted per country, for the colours. */
  rowsBy: RowsByRegion | null;
  busy: { share: number | null; name: string } | null;
  error: string | null;
  /** In a shared session: the others look at rows from a file that this viewer does not have. */
  missing: boolean;
  /** There are few enough rows for spots. */
  spots: boolean;
  height: Measure;
  /** Null: the same as the height. */
  colour: Measure | null;
  /** The cell size as an order of the grid; null follows the zoom. */
  order: number | null;
  scale: ColumnScale | null;
  hover: GlobeHover | null;
  regions: Partial<Record<SetId, RegionInfo[]>>;
  picked: string[];
  /** Count only the picked countries. */
  onlyPicked: boolean;
  lat: AreaFilter['lat'];
  lon: AreaFilter['lon'];
  ring: AreaFilter['ring'];
  totals: Totals | null;
  set: (p: Partial<LayerState>) => void;
  patchLook: (p: Partial<ColumnLook>) => void;
  patchTraffic: (p: Partial<TrafficLook>) => void;
  patchTrackFilter: (p: Partial<TrackFilter>) => void;
  patchCountries: (p: Partial<CountryLook>) => void;
  patchCharts: (p: Partial<ChartsState>) => void;
  /** Adds a country to the picked ones, or takes it off. */
  togglePick: (id: string) => void;
}

export const useGlobeLayers = create<LayerState>((set, get) => ({
  ...load(),
  data: null,
  from: null,
  loads: { data: 0, shapes: 0 },
  charts: NO_CHARTS,
  tracks: null,
  days: null,
  bands: null,
  grid: null,
  trackFilter: EVERY_TRACK,
  gap: GAP_LIMIT,
  replay: null,
  table: null,
  shapes: null,
  values: null,
  rowsBy: null,
  compare: null,
  drawing: null,
  busy: null,
  error: null,
  missing: false,
  spots: false,
  height: { kind: 'count', column: 0 },
  colour: null,
  order: null,
  scale: null,
  hover: null,
  regions: {},
  picked: [],
  onlyPicked: true,
  lat: null,
  lon: null,
  ring: null,
  totals: null,
  set: (p) => set(p),
  patchLook: (p) => set({ look: { ...get().look, ...p } }),
  patchTraffic: (p) => set({ traffic: { ...get().traffic, ...p } }),
  patchTrackFilter: (p) => set({ trackFilter: { ...get().trackFilter, ...p } }),
  patchCharts: (p) => set({ charts: { ...get().charts, ...p } }),
  patchCountries: (p) => {
    const before = get().countries;
    const countries = { ...before, ...p };
    // Another set of shapes: the picked ones are not in it.
    set(countries.set === before.set ? { countries } : { countries, picked: [] });
  },
  togglePick: (id) => {
    const p = get().picked;
    set({ picked: p.includes(id) ? p.filter((x) => x !== id) : [...p, id] });
  },
}));

useGlobeLayers.subscribe((s, p) => {
  if (!globeKeep.on) return;
  if (s.mode === p.mode && s.base === p.base && s.atmosphere === p.atmosphere && s.names === p.names && s.look === p.look && s.traffic === p.traffic && s.countries === p.countries) return;
  try {
    const { mode, traffic, base, atmosphere, names, look, countries } = s;
    localStorage.setItem(KEY, JSON.stringify({ mode, traffic, base, atmosphere, names, look, countries }));
  } catch {
    // Private mode: the choice lasts this visit.
  }
});

/** The replay of the paths, its clock to the frame, as `unitsClock` for a recording. */
export const pathsClock = {
  time: 0,
  told: 0,
  seeks: 0,
  session: null as (() => number | null) | null,
};

useGlobeLayers.subscribe((s) => {
  if (!s.replay || s.replay.at === pathsClock.told) return;
  pathsClock.time = pathsClock.told = s.replay.at;
  pathsClock.seeks++;
});

/** What is counted: the picked countries, the band, the drawn area and what was picked in the charts; pointing at a mark there stands in for its chart's own pick. */
export function areaFilter(s: Pick<LayerState, 'onlyPicked' | 'picked' | 'countries' | 'lat' | 'lon' | 'ring' | 'charts'>): AreaFilter {
  const { filters, peek } = s.charts;
  const f: AreaFilter = { ...NO_FILTER, set: s.countries.set, regions: s.onlyPicked ? s.picked : [], lat: s.lat, lon: s.lon, ring: s.ring };
  const values = peek && peek.id !== 'region' && peek.id !== 'lat' ? [...filters.filter((x) => x.id !== peek.id), peek as ValueFilter] : filters;
  if (values.length) f.values = values;
  if (peek?.id === 'region') f.regions = [(peek as { region: string }).region];
  if (peek?.id === 'lat') f.lat = (peek as { lat: [number, number] }).lat;
  return f;
}

/** Colours of picked countries, told apart in order. */
export const PICK_COLOURS: Array<[number, number, number]> = [
  [0.86, 0.33, 0.3],
  [0.3, 0.62, 0.88],
  [0.45, 0.74, 0.4],
  [0.91, 0.69, 0.27],
  [0.68, 0.48, 0.88],
  [0.3, 0.74, 0.72],
  [0.9, 0.52, 0.7],
];
export const pickColour = (i: number) => PICK_COLOURS[i % PICK_COLOURS.length];
