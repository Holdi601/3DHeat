/**
 * What the World map's data worker does with each question
 * (src/globe/dataWorker.ts is only the wire): it holds the rows and the
 * shapes, and answers with columns, totals, shapes and names.
 */

import { ChartCounter, type ChartCount, type ChartsAsk } from './charts';
import { cellArea, cellCentre, MAX_ORDER, orderFor } from './cells';
import { layoutCells, packValues, type CellLayout, type CellValues } from './columnsMesh';
import { BANDS, CellPicture, Days, writeDay } from './days';
import { GlobeData, type AreaFilter, type Measure, type SetId, type Tally } from './data';
import { PointSink, type HeatPoints } from './heat';
import { TarError } from './tar';
import { DensityGrid, packTile, type GridInfo } from './grid';
import { E7, readTable, textOf, type PlaceCategory, type Places, type RegionTable } from './places';
import { isRaster, openRaster, RasterError } from './raster';
import { rasterPlaces } from './rasterPlaces';
import { COAST_REACH, decodeRegions, inflateRaw, packHeader, regionArea, RegionIndex, RegionNames, type Region, type RegionSet } from './regions';
import { topGrid, type TopGrid } from './raisedTops';
import { decodePopulation } from './sample';
import { buildShapeMesh, type ShapeMesh } from './shapeMesh';
import { readTraces, type TraceCrew } from './tracesRead';
import { LegSink, NO_HEIGHT, type Craft, type TraceRow } from './traces';
import { EVERY_TRACK, TrackSet, type TrackCount, type TrackCounts, type TrackFilter, type TrackLevel, type TracksInfo } from './tracks';

export type Asset = 'countries-50m' | 'countries-10m' | 'provinces-10m' | 'places' | 'population';

/** What the page needs to know about the loaded rows. */
export interface PlacesMeta {
  kind: 'places';
  name: string;
  count: number;
  rows: number;
  skipped: number;
  columns: Array<{ name: string; tally: Tally }>;
  weight: number;
  order: number | null;
  sourceCells: number | null;
  unitless: boolean;
  credit: Places['credit'] | null;
  /** South, west, north, east. */
  box: [number, number, number, number];
  /** The rows for the spots, near ones merged; null when there are too many for them. */
  heat: HeatPoints | null;
  /** Columns of words, for charts. */
  categories: Array<Pick<PlaceCategory, 'name' | 'labels' | 'is'>>;
  /** First and last moment, seconds, and lowest and highest place, metres, when the rows say it and they differ. */
  time: [number, number] | null;
  alt: [number, number] | null;
  /** The rows also make paths. */
  tracks?: TracksMeta;
  /** The rows are days of traffic added up from their summaries. */
  days?: DaysMeta;
  /** The rows are a raster that can be shown whole, cell by cell. */
  grid?: GridMeta;
}

/** Days of traffic from their summaries (`days.ts`). */
export interface DaysMeta {
  /** Names of the days, in time. */
  days: string[];
  from: number;
  to: number;
  crafts: number;
  legs: number;
  read: number;
  byHour: number[];
  /** Kilometres in each band of height. */
  byBand: number[];
  types: TrackCount[];
  airlines: TrackCount[];
  gap: number;
  /** Files left out: opened twice, or no summaries. */
  left: string[];
}

/** A raster shown as itself (`grid.ts`). */
export interface GridMeta extends GridInfo {
  width: number;
  height: number;
  /** Metres across a cell near the equator. */
  cellMetres: number;
  /** The file does not say what its numbers count: quiet to busy is all that can be said. */
  unitless: boolean;
  /** The numbers are measured, not counted per cell. */
  measured: boolean;
  /** Cells across the blocks that columns and totals are made of; 1: every cell for itself. */
  block: number;
}

export interface TableMeta {
  kind: 'regions';
  name: string;
  set: SetId;
  columns: string[];
  times: string[];
  /** Per row that names a region: which, when, and its values. */
  rows: Array<{ region: string; time: number; values: number[] }>;
  /** Names that are no region here (a table's "World", "Euro area"). */
  unknown: string[];
}

/** South, west, north, east of shapes, by their outer rings. */
export function boxOf(shapes: RegionSet['shapes']): PlacesMeta['box'] {
  const box: PlacesMeta['box'] = [90, 180, -90, -180];
  for (const [ring] of shapes.flat())
    for (let i = 0; i + 1 < (ring?.length ?? 0); i += 2) {
      box[0] = Math.min(box[0], ring[i + 1]);
      box[1] = Math.min(box[1], ring[i]);
      box[2] = Math.max(box[2], ring[i + 1]);
      box[3] = Math.max(box[3], ring[i]);
    }
  return box;
}

export interface ShapesMeta {
  kind: 'shapes';
  name: string;
  columns: string[];
  regions: Region[];
  /** South, west, north, east of them all. */
  box: PlacesMeta['box'];
}

/** Paths: what they are, and the same as rows (path in cells) for columns and totals. */
export interface TracksMeta {
  kind: 'tracks';
  name: string;
  info: TracksInfo;
  /** Null when the rows shown are the user's own and stay. */
  places: PlacesMeta | null;
  /** How busy the cells are, quantiles (`densityGl.ts`). */
  ranks: Float32Array;
  /** Archives that ended early: part of the day is missing. */
  cut: string[];
}

export interface LoadError {
  kind: 'error';
  /** What the message names (missing files). */
  detail?: string;
  error: 'archive' | 'missingParts' | 'noColumns' | 'noRows' | 'notGeoJson' | 'format' | 'compression' | 'projection' | 'place' | 'tooLarge';
}

export type LoadResult = TracksMeta | PlacesMeta | TableMeta | ShapesMeta | LoadError;

export interface RegionInfo extends Region {
  /** Square metres. */
  area: number;
  /** Its southernmost and northernmost latitude. */
  lats: [number, number];
}

export interface Ask {
  file: { args: { file: File; lang: string }; answer: LoadResult };
  rows: { args: { name: string; lat: Int32Array; lon: Int32Array; alt: Float32Array | null; columns: Array<{ name: string; data: Float64Array }>; categories?: PlaceCategory[]; time?: Float64Array; who?: Int32Array; rows: number; skipped: number }; answer: LoadResult };
  /** Aircraft traces: archives in parts, or trace files. `words` names the rows' columns. */
  traces: { args: { files: File[]; words: TrackWords }; answer: LoadResult };
  /** Rows of things that move, each with whose it is and when. */
  tracks: { args: TrackRows; answer: TracksMeta | null };
  /** The summary of the paths on the map, as a file. */
  daySummary: { args: Record<string, never>; answer: Uint8Array | null };
  /** Summaries of days, added up. */
  days: { args: { files: File[]; words: TrackWords }; answer: LoadResult };
  /** Only some of the bands of height, from one to another (not including it). */
  dayBands: { args: { from: number; to: number }; answer: PlacesMeta | null };
  trackLevel: { args: { level: number }; answer: TrackLevel | null };
  /** Counts the paths again by a filter: which legs stay, and the rows made of them. */
  trackMask: { args: { filter: TrackFilter }; answer: Uint8Array | null };
  trackFilter: { args: { filter: TrackFilter; gap: number }; answer: { ranks: Float32Array; places: PlacesMeta | null } | null };
  /** A picture tile of the raster: shares of its largest value, as halves (`packTile`). */
  gridTile: { args: { z: number; x: number; y: number }; answer: Uint16Array | null };
  gridLook: { args: { measured: boolean }; answer: GridInfo | null };
  moving: { args: { from: number; to: number }; answer: { pieces: ArrayBuffer; count: number } | null };
  leg: { args: { leg: number }; answer: { label: string; craft: Craft; airline: string; from: number; to: number } | null };
  sample: { args: Record<string, never>; answer: LoadResult };
  clear: { args: Record<string, never>; answer: null };
  regions: { args: { set: SetId; lang: string }; answer: RegionInfo[] };
  mesh: { args: { set: SetId; fine: boolean }; answer: { ids: string[]; mesh: ShapeMesh } };
  level: { args: { order: number; height: Measure; colour: Measure; layout: boolean }; answer: { layout: CellLayout | null; values: CellValues; wanted: number } | null };
  filter: { args: { filter: AreaFilter; column: number }; answer: { kept: Tally; all: Tally } };
  charts: { args: ChartsAsk; answer: ChartCount[] };
  /** The paths counted for their charts, in the area counted now. */
  trackCounts: { args: { filter: TrackFilter; gap: number }; answer: TrackCounts | null };
  /** What the kept rows weigh in each spot (`PlacesMeta.heat`); null: all of them, as they came. */
  spots: { args: Record<string, never>; answer: Float32Array | null };
  /** Whose rows are kept, whenever they were: each word of a column of words (1 kept); null: everybody's. */
  whoKept: { args: { category: number }; answer: Uint8Array | null };
  byRegion: { args: { set: SetId; column: number; all: boolean }; answer: { ids: string[]; tallies: Tally[]; none: Tally } | null };
  tops: { args: { set: SetId }; answer: { ids: string[]; grid: TopGrid } | null };
  pick: { args: { set: SetId; lat: number; lon: number; reach: number }; answer: string | null };
  cell: { args: { order: number; key: number }; answer: { lat: number; lon: number; country: string | null; near: { name: string; km: number } | null } };
  towns: { args: Record<string, never>; answer: Array<[string, number, number, string, number, number]> };
}
export type AskKind = keyof Ask;

export interface TrackWords {
  km: string;
  hours: string;
}

export interface TrackRows {
  name: string;
  lat: Int32Array;
  lon: Int32Array;
  alt: Float32Array | null;
  /** Seconds since 1970, or since any beginning. */
  time: Float64Array;
  /** Index of whose row it is, -1 nobody's. */
  who: Int32Array;
  names: string[];
}

/** Seconds without a position a path is drawn over when nothing else was chosen. */
export const GAP_LIMIT = 1800;

/** Names of files that count traffic without saying in what: only quiet to busy is said of them. */
const TRAFFIC = /densit|traffic|verkehr|\bais\b|shipping/i;
const MAX_SPOT_ROWS = 6_000_000;
/** Most cells the rows made of paths may have. */
const MAX_TRACK_CELLS = 3_200_000;

export class DataHost {
  readonly data = new GlobeData();
  private readonly charts = new ChartCounter(this.data);
  /** Per row the spot it is part of (-1 none) and what it weighs there. */
  private spotOf: Int32Array | null = null;
  private spotWeight: ArrayLike<number> | null = null;
  private spotCount = 0;
  private readonly loading = new Map<string, Promise<unknown>>();
  tracks: TrackSet | null = null;
  private grid: DensityGrid | null = null;
  private picture: CellPicture | null = null;
  private days: Days | null = null;
  private trackName = '';
  private trackWords: TrackWords = { km: 'km', hours: 'h' };
  private trackOrder = 9;
  private trackCredit: Places['credit'];
  /** The rows shown are made of the paths, and follow their filter. */
  private rowsOfPaths = false;
  private townList: Array<[string, number, number, string, number, number]> | null = null;

  constructor(
    private readonly asset: (a: Asset) => Promise<ArrayBuffer>,
    private readonly progress: (share: number | null, text: string) => void = () => undefined,
    private readonly crew?: () => TraceCrew,
  ) {}

  private once<T>(key: string, make: () => Promise<T>): Promise<T> {
    let p = this.loading.get(key) as Promise<T> | undefined;
    if (!p) {
      p = make();
      this.loading.set(key, p);
      p.catch(() => this.loading.delete(key));
    }
    return p;
  }

  private pack(a: Asset): Promise<RegionSet> {
    return this.once(a, async () => decodeRegions(await inflateRaw(await this.asset(a))));
  }

  /** The set's shapes and index, loaded when first asked for. */
  private async need(id: SetId): Promise<{ set: RegionSet; index: RegionIndex } | null> {
    if (!this.data.sets.has(id)) {
      if (id === 'file') return null;
      await this.once(`index ${id}`, async () => {
        const set = await this.pack(id === 'countries' ? 'countries-10m' : 'provinces-10m');
        this.data.setRegions(id, set);
      });
    }
    return this.data.sets.get(id)!;
  }

  private names(set: RegionSet, lang: string): RegionNames {
    let dn: Intl.DisplayNames | null = null;
    try {
      dn = new Intl.DisplayNames([lang], { type: 'region' });
    } catch {
      dn = null;
    }
    return new RegionNames(set, (r) => {
      try {
        const n = dn && r.a2 ? dn.of(r.a2) : undefined;
        return n ? [n] : [];
      } catch {
        return [];
      }
    });
  }

  private take(p: Places, weight: number, spots = true): PlacesMeta {
    this.tracks = null;
    this.grid = null;
    this.picture = null;
    this.data.setPlaces(p);
    this.charts.clear();
    this.spotOf = this.spotWeight = null;
    const q = this.data.places!;
    let s = 90;
    let n = -90;
    let w = 180;
    let e = -180;
    for (let i = 0; i < q.count; i++) {
      const la = q.lat[i] / E7;
      const lo = q.lon[i] / E7;
      if (la < s) s = la;
      if (la > n) n = la;
      if (lo < w) w = lo;
      if (lo > e) e = lo;
    }
    let heat: HeatPoints | null = null;
    if (spots && q.count <= MAX_SPOT_ROWS) {
      const sink = new PointSink();
      const d = weight >= 0 ? q.columns[weight].data : q.columns.length === 1 && (q.order !== undefined || q.sourceCells) ? q.columns[0].data : null;
      const of = new Int32Array(q.count);
      for (let i = 0; i < q.count; i++) of[i] = sink.add(q.lat[i] / E7, q.lon[i] / E7, q.alt ? q.alt[i] : 0, d ? (d[i] === d[i] ? d[i] : 1) : 1);
      heat = sink.done(q.name);
      this.spotOf = of;
      this.spotWeight = d;
      this.spotCount = heat.count;
      heat.rows = q.rows;
      heat.skipped += q.skipped;
      if (!heat.count) heat = null;
    }
    return {
      kind: 'places',
      name: q.name,
      count: q.count,
      rows: q.rows,
      skipped: q.skipped,
      columns: q.columns.map((c, i) => ({ name: c.name, tally: this.data.total(i, true) })),
      weight,
      order: q.order ?? null,
      sourceCells: q.sourceCells ?? null,
      unitless: !!q.unitless,
      credit: q.credit ?? null,
      box: [s, w, n, e],
      heat,
      categories: (q.categories ?? []).map(({ name, labels, is }) => ({ name, labels, is })),
      time: q.time ? spanOf(q.time) : null,
      alt: q.alt ? spanOf(q.alt) : null,
    };
  }

  /** The legs whose rows the filter keeps, whenever they were (the time cuts the paths themselves). */
  private legsKept(): Uint8Array | null {
    const t = this.tracks;
    const who = this.data.places?.who;
    if (!t || !who || !this.data.filteredBut('time')) return null;
    let most = 0;
    for (const c of t.crafts) most = Math.max(most, (c.who ?? -1) + 1);
    const kept = this.data.whoKept(who, most, 'time');
    return Uint8Array.from(t.craft, (c) => (t.crafts[c].who === undefined ? 1 : kept[t.crafts[c].who!]));
  }

  /** Rows of path in cells for the paths kept, as columns and totals use them. */
  private async pathRows(filter: TrackFilter, gap: number): Promise<{ places: Places; ranks: Float32Array }> {
    const index = (await this.need('countries'))?.index ?? null;
    const places = this.tracks!.cells(this.trackOrder, filter, gap, this.trackName, this.trackWords, index);
    places.credit = this.trackCredit;
    return { places, ranks: quantiles(places.columns[0].data, 1e6 / cellArea(this.trackOrder)) };
  }

  private async takeTracks(set: TrackSet, name: string, words: TrackWords | null, cut: string[], credit?: Places['credit']): Promise<TracksMeta | null> {
    if (!set.legs) return null;
    this.tracks = set;
    this.trackName = name;
    this.rowsOfPaths = !!words;
    if (words) this.trackWords = words;
    this.trackCredit = credit;
    this.trackOrder = pathOrder(set);
    const info = set.info(GAP_LIMIT);
    const { places, ranks } = await this.pathRows(EVERY_TRACK, GAP_LIMIT);
    return { kind: 'tracks', name, info, places: words ? this.pathMeta(places, set) : null, ranks, cut };
  }

  /** Rows of path in place of the rows shown. */
  private pathMeta(places: Places, set: TrackSet): PlacesMeta | null {
    if (!places.count) return null;
    const meta = this.take(places, 0, false);
    this.tracks = set;
    this.rowsOfPaths = true;
    return meta;
  }

  private dayMeta(from: number, to: number, left: string[]): PlacesMeta {
    const d = this.days!;
    const heads = [...d.heads].sort((a, b) => a.from - b.from);
    const name = heads.length > 1 ? `${heads[0].name} … ${heads[heads.length - 1].name}` : heads[0].name;
    const p = d.places(from, to, name, this.trackWords);
    const picture = new CellPicture(p.order!, p.lat, p.lon, p.columns[0].data);
    const ranks = quantiles(p.columns[0].data, 1e6 / cellArea(p.order!));
    const meta = this.take(p, 0, false);
    this.picture = picture;
    meta.days = { ...d.summary(), days: heads.map((h) => h.name), byBand: d.byBand(), gap: Math.max(...heads.map((h) => h.gap)), left };
    meta.grid = { ranks, maxZoom: picture.maxZoom, filled: p.count, top: picture.top, width: 0, height: 0, cellMetres: Math.sqrt(cellArea(p.order!)), unitless: false, measured: false, block: 1 };
    return meta;
  }

  /** Paths of rows that say whose they are and when. */
  private async pathsOf(a: TrackRows): Promise<TracksMeta | null> {
    const n = new Uint32Array(a.names.length + 1);
    for (const w of a.who) if (w >= 0) n[w + 1]++;
    for (let i = 0; i < a.names.length; i++) n[i + 1] += n[i];
    const order = new Uint32Array(n[a.names.length]);
    const next = n.slice();
    for (let i = 0; i < a.who.length; i++) if (a.who[i] >= 0) order[next[a.who[i]]++] = i;
    const tolerance = a.who.length > 20e6 ? 20 : a.who.length > 4e6 ? 5 : 1;
    const sink = new LegSink(tolerance, false);
    for (let w = 0; w < a.names.length; w++) {
      const rows = order.subarray(n[w], n[w + 1]).sort((x, y) => a.time[x] - a.time[y]);
      sink.add(
        { id: a.names[w], who: w },
        Array.from(rows, (i): TraceRow => ({ time: a.time[i], lat: a.lat[i] / E7, lon: a.lon[i] / E7, alt: a.alt ? a.alt[i] : NO_HEIGHT, speed: NaN, track: NaN, stale: false, leg: false, callsign: a.names[w], source: 'other' })),
      );
    }
    return this.takeTracks(new TrackSet([sink.done()], tolerance, false), a.name, null, []);
  }

  private async table(t: RegionTable, lang: string): Promise<TableMeta> {
    const unknown = new Set<string>();
    const match = (names: RegionNames, set: RegionSet) => {
      const rows: TableMeta['rows'] = [];
      unknown.clear();
      for (const r of t.rows) {
        let at = r.code ? names.find(r.code) : -1;
        if (at < 0 && r.key) at = names.find(r.key);
        if (at < 0) unknown.add(r.key || r.code!);
        else rows.push({ region: set.regions[at].id, time: r.time, values: r.values });
      }
      return rows;
    };
    let set: SetId = 'countries';
    const c = (await this.need('countries'))!;
    let rows = match(this.names(c.set, lang), c.set);
    if (rows.length < t.rows.length / 2) {
      // More of them may be states or provinces, or the shapes the user opened.
      const missed = [...unknown];
      for (const other of ['file', 'provinces'] as const) {
        const o = await this.need(other);
        if (!o) continue;
        const again = match(this.names(o.set, lang), o.set);
        if (again.length > rows.length) {
          rows = again;
          set = other;
          missed.splice(0, missed.length, ...unknown);
        }
      }
      unknown.clear();
      missed.forEach((x) => unknown.add(x));
    }
    return { kind: 'regions', name: t.name, set, columns: t.columns, times: t.times, rows, unknown: [...unknown] };
  }

  readonly on: { [K in AskKind]: (a: Ask[K]['args']) => Promise<Ask[K]['answer']> | Ask[K]['answer'] } = {
    file: async ({ file, lang }) => {
      try {
        if (isRaster(file.name)) {
          const r = await openRaster(file, file.name);
          const c = await this.need('countries');
          const grid = r.info.aligned ? new DensityGrid(r) : null;
          const { places, block } = await rasterPlaces(r, file.name, 'value', c?.index ?? null, { progress: (s) => this.progress(s, file.name), also: grid ? (y, rows, data) => grid.add(y, rows, data) : undefined });
          if (!places.count) return { kind: 'error', error: 'noRows' };
          places.unitless = TRAFFIC.test(file.name);
          const meta = this.take(places, 0);
          const look = grid?.finish();
          if (grid && look?.filled) {
            this.grid = grid;
            meta.grid = { ...look, width: r.info.width, height: r.info.height, cellMetres: r.info.cellMetres, unitless: places.unitless, measured: false, block };
          }
          return meta;
        }
        const t = await readTable(textOf(file), file.name, (chars) => this.progress(Math.min(0.99, chars / Math.max(1, file.size)), file.name));
        if (t.kind === 'places') {
          const { path, lat, lon, alt } = t.places;
          delete t.places.path;
          t.places.who = path?.who;
          const rows = path && { name: file.name, lat, lon, alt, ...path };
          const meta = this.take(t.places, t.weight);
          if (rows) meta.tracks = (await this.pathsOf(rows)) ?? undefined;
          return meta;
        }
        if (t.kind === 'regions') return await this.table(t.table, lang);
        if (t.kind === 'shapes') {
          this.data.setRegions('file', t.set);
          this.loading.delete('mesh file');
          return { kind: 'shapes', name: file.name, columns: t.columns, regions: t.set.regions, box: boxOf(t.set.shapes) };
        }
        return t;
      } catch (err) {
        if (err instanceof RasterError) return { kind: 'error', error: err.why };
        if (err instanceof RangeError) return { kind: 'error', error: 'tooLarge' };
        throw err;
      } finally {
        this.progress(null, '');
      }
    },
    rows: (a) => this.take({ name: a.name, count: a.lat.length, rows: a.rows, skipped: a.skipped, lat: a.lat, lon: a.lon, alt: a.alt, columns: a.columns, categories: a.categories, time: a.time, who: a.who }, -1),
    traces: async ({ files, words }) => {
      try {
        const got = await readTraces(files, (s) => this.progress(Math.min(0.97, s), files[0].name), this.crew?.());
        if (got.missing.length) return { kind: 'error', error: 'missingParts', detail: got.missing.join(', ') };
        const set = new TrackSet(got.batches.splice(0), got.tolerance, true);
        const name = files[0].name.replace(/\.tar(\.\w+)?$/, '');
        const credit = got.from === 'adsb.lol' ? { text: 'Flight data: adsb.lol contributors, ODbL 1.0', href: 'https://www.adsb.lol/docs/open-data/historical/' } : undefined;
        return (await this.takeTracks(set, name, words, got.cut, credit)) ?? { kind: 'error', error: 'noRows' };
      } catch (err) {
        if (err instanceof TarError) return { kind: 'error', error: 'archive' };
        if (err instanceof RangeError) return { kind: 'error', error: 'tooLarge' };
        throw err;
      } finally {
        this.progress(null, '');
      }
    },
    tracks: (a) => this.pathsOf(a),
    trackLevel: ({ level }) => this.tracks?.level(level) ?? null,
    trackMask: ({ filter }) => {
      const m = this.tracks?.mask(filter) ?? null;
      const kept = m && this.legsKept();
      if (kept) for (let i = 0; i < m.length; i++) m[i] &= kept[i];
      return m;
    },
    trackFilter: async ({ filter, gap }) => {
      const t = this.tracks;
      if (!t) return null;
      const { places, ranks } = await this.pathRows(filter, gap);
      return { ranks, places: this.rowsOfPaths ? this.pathMeta(places, t) : null };
    },
    daySummary: async () => {
      if (!this.tracks) return null;
      const index = (await this.need('countries'))?.index ?? null;
      return writeDay(this.tracks, this.trackName, GAP_LIMIT, index, this.trackCredit);
    },
    days: async ({ files, words }) => {
      const days = new Days();
      const left: string[] = [];
      try {
        for (const [i, f] of files.entries()) {
          this.progress(i / files.length, f.name);
          if ((await days.add(await f.arrayBuffer())) !== 'added') left.push(f.name);
        }
        if (!days.heads.length) return { kind: 'error', error: 'noRows' };
        this.trackWords = words;
        this.days = days;
        return this.dayMeta(0, BANDS.length, left);
      } catch (err) {
        if (err instanceof RangeError) return { kind: 'error', error: 'tooLarge' };
        throw err;
      } finally {
        this.progress(null, '');
      }
    },
    dayBands: ({ from, to }) => (this.days ? this.dayMeta(from, to, []) : null),
    moving: ({ from, to }) => this.tracks?.moving(from, to) ?? null,
    leg: ({ leg }) => {
      const t = this.tracks;
      if (!t || leg < 0 || leg >= t.legs) return null;
      const at = (i: number) => t.base + t.time[i] / 10;
      return { label: t.labels[leg], craft: t.crafts[t.craft[leg]], airline: t.airlines[t.airline[leg]], from: at(t.starts[leg]), to: at(t.starts[leg + 1] - 1) };
    },
    sample: async () => {
      await this.need('countries');
      return this.take(decodePopulation(await inflateRaw(await this.asset('population'))), 0);
    },
    gridTile: async ({ z, x, y }) => {
      const t = this.picture ? this.picture.tile(z, x, y) : await this.grid?.tile(z, x, y);
      return t ? packTile(t) : null;
    },
    gridLook: ({ measured }) => this.grid?.look(measured) ?? null,
    clear: () => {
      this.tracks = null;
      this.grid = null;
      this.picture = null;
      this.days = null;
      this.data.clear();
      this.charts.clear();
      this.spotOf = this.spotWeight = null;
      return null;
    },
    regions: async ({ set, lang }) => {
      const s = await this.need(set);
      if (!s) return [];
      let dn: Intl.DisplayNames | null = null;
      try {
        if (set === 'countries' && lang !== 'en') dn = new Intl.DisplayNames([lang], { type: 'region' });
      } catch {
        dn = null;
      }
      return s.set.regions.map((r, i) => {
        let name = set === 'provinces' && lang !== 'en' && r.own ? r.own : r.name;
        try {
          if (dn && r.a2) name = dn.of(r.a2) ?? name;
        } catch {
          // The code is unknown to the browser: the English name stays.
        }
        return { ...r, name, long: name !== r.name ? r.name : r.long, area: regionArea(s.set.shapes[i]), lats: latsOf(s.set.shapes[i]) };
      });
    },
    mesh: ({ set, fine }) =>
      this.once(`mesh ${set}${set === 'countries' && !fine ? ' coarse' : ''}`, async () => {
        const s = set === 'countries' && !fine ? await this.pack('countries-50m') : (await this.need(set))!.set;
        return { ids: s.regions.map((r) => r.id), mesh: buildShapeMesh(s) };
      }).then((m) => {
        // Handed over for good: made again if ever asked for again.
        this.loading.delete(`mesh ${set}${set === 'countries' && !fine ? ' coarse' : ''}`);
        return m;
      }),
    level: ({ order, height, colour, layout }) => {
      if (!this.data.count) return null;
      const o = this.data.finest(order);
      return { layout: layout ? layoutCells(o, this.data.cells(o)) : null, values: packValues(this.data.level(o, height, colour)), wanted: order };
    },
    filter: async ({ filter, column }) => {
      if (filter.regions.length) await this.need(filter.set);
      this.data.setFilter(filter);
      return { kept: this.data.total(column), all: this.data.total(column, true) };
    },
    charts: async (a) => {
      if (a.want.some((w) => w.id === 'region')) await this.need(a.set);
      return this.charts.count(a);
    },
    trackCounts: async ({ filter, gap }) => {
      if (!this.tracks) return null;
      if (this.data.filter.regions.length) await this.need(this.data.filter.set);
      return this.tracks.counts(filter, gap, this.data.inArea());
    },
    spots: () => {
      const of = this.spotOf;
      if (!of || !this.data.filteredBut(null)) return null;
      const w = this.spotWeight;
      const out = new Float32Array(this.spotCount);
      this.data.each(null, [0, this.data.count], (i) => {
        if (of[i] >= 0) out[of[i]] += w && w[i] === w[i] ? w[i] : 1;
      });
      return out;
    },
    whoKept: ({ category }) => {
      const c = this.data.places?.categories?.[category];
      return c && this.data.filteredBut('time') ? this.data.whoKept(c.of, c.labels.length, 'time') : null;
    },
    byRegion: async ({ set, column, all }) => {
      const s = await this.need(set);
      const t = this.data.byRegion(set, column, all);
      return s && t ? { ids: s.set.regions.map((r) => r.id), tallies: t.regions, none: t.none } : null;
    },
    tops: async ({ set }) => {
      const s = await this.need(set);
      return s ? { ids: s.set.regions.map((r) => r.id), grid: topGrid(s.index, COAST_REACH) } : null;
    },
    pick: async ({ set, lat, lon, reach }) => {
      const s = await this.need(set);
      const at = s ? s.index.at(lat, lon, reach) : -1;
      return at < 0 ? null : s!.set.regions[at].id;
    },
    cell: async ({ order, key }) => {
      const [lat, lon] = cellCentre(order, key);
      const s = await this.need('countries');
      const at = s ? s.index.at(lat, lon, COAST_REACH) : -1;
      return { lat, lon, country: at < 0 ? null : s!.set.regions[at].id, near: await this.near(lat, lon) };
    },
    towns: () => this.towns(),
  };

  private async towns(): Promise<Array<[string, number, number, string, number, number]>> {
    this.townList ??= packHeader<{ places: Array<[string, number, number, string, number, number]> }>(await inflateRaw(await this.asset('places'))).head.places;
    return this.townList;
  }

  /** The nearest town, unless it is too far to say anything. */
  private async near(lat: number, lon: number): Promise<{ name: string; km: number } | null> {
    const list = await this.towns();
    const c = Math.cos((lat * Math.PI) / 180);
    let best = Infinity;
    let name = '';
    for (const p of list) {
      const dy = p[1] - lat;
      if (Math.abs(dy) > 3) continue;
      let dx = Math.abs(p[2] - lon);
      if (dx > 180) dx = 360 - dx;
      const d = dy * dy + dx * dx * c * c;
      if (d < best) {
        best = d;
        name = p[0];
      }
    }
    const km = Math.sqrt(best) * 111.2;
    return km <= 250 ? { name, km } : null;
  }
}

/** Lowest and highest of the numbers; null when there are none or all are the same. */
function spanOf(d: ArrayLike<number>): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < d.length; i++) {
    if (d[i] < lo) lo = d[i];
    if (d[i] > hi) hi = d[i];
  }
  return hi > lo ? [lo, hi] : null;
}

function latsOf(polys: Float64Array[][]): [number, number] {
  let s = 90;
  let n = -90;
  for (const [ring] of polys) {
    for (let i = 1; i < ring.length; i += 2) {
      if (ring[i] < s) s = ring[i];
      if (ring[i] > n) n = ring[i];
    }
  }
  return [s, n];
}

/** Even quantiles of the filled cells' values, each times `per`. */
export function quantiles(values: Float64Array, per: number, steps = 1000): Float32Array {
  const s = values.filter((v) => v > 0).sort();
  return Float32Array.from({ length: steps + 1 }, (_, i) => (s.length ? s[Math.round((i / steps) * (s.length - 1))] * per : 0));
}

/** The finest cells for paths: not finer than the thinning bears, nor more of them than a page can hold. */
function pathOrder(t: TrackSet): number {
  let s = 90;
  let n = -90;
  let w = 180;
  let e = -180;
  for (let i = 0; i < t.points; i++) {
    const la = t.lat[i] / E7;
    const lo = t.lon[i] / E7;
    if (la < s) s = la;
    if (la > n) n = la;
    if (lo < w) w = lo;
    if (lo > e) e = lo;
  }
  const area = Math.max(1, (n - s) * (e - w) * 111_320 ** 2 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  let order = Math.min(MAX_ORDER, orderFor(Math.max(20, t.tolerance * 40)));
  while (order > 0 && area / cellArea(order) > MAX_TRACK_CELLS) order--;
  return order;
}

/** The buffers in an answer, to hand over instead of copying. Rows' and shapes' own arrays are never among them. */
export function transfers(kind: AskKind, answer: unknown): Transferable[] {
  const out: Transferable[] = [];
  const add = (...a: Array<ArrayBufferView | null | undefined>) => {
    for (const v of a) if (v && v.buffer instanceof ArrayBuffer && !out.includes(v.buffer)) out.push(v.buffer);
  };
  if (kind === 'level' && answer) {
    const a = answer as NonNullable<Ask['level']['answer']>;
    add(a.values.values, a.values.rows, a.layout?.keys, a.layout?.places);
  } else if (kind === 'mesh') {
    const m = (answer as Ask['mesh']['answer']).mesh;
    add(m.vertices, m.across, m.indices, m.ranges, m.lines, m.lineRanges, m.bounds);
  } else if (kind === 'tops' && answer) {
    const { grid } = answer as NonNullable<Ask['tops']['answer']>;
    add(grid.region, grid.cap);
  } else if (kind === 'gridTile' || kind === 'spots') {
    add(answer as Uint16Array | Float32Array | null);
  } else if (kind === 'trackLevel' && answer) {
    out.push((answer as TrackLevel).points);
  } else if (kind === 'moving' && answer) {
    out.push((answer as NonNullable<Ask['moving']['answer']>).pieces);
  } else if ((kind === 'file' || kind === 'rows' || kind === 'sample') && (answer as LoadResult).kind === 'places') {
    const h = (answer as PlacesMeta).heat;
    if (h) add(h.lat, h.lon, h.alt, h.weight);
  }
  return out;
}
