/**
 * Tables for the World map: rows with a place on the earth and any number of
 * number columns (`Places`), or rows named after countries or regions
 * (`RegionTable`), or shapes of the user's own with values (GeoJSON
 * polygons). Read in slices as the file streams in, so a large file never has
 * to be one string.
 */

import { parseCoordinate } from './coords';
import { cellCentre, cellOf } from './cells';
import type { Region, RegionSet } from './regions';

export interface PlaceColumn {
  name: string;
  /** One value a row; NaN where the row has none. */
  data: Float64Array;
}

/** Words a row has one of: a side, a type, whose it is. */
export interface PlaceCategory {
  name: string;
  labels: string[];
  /** Index into `labels`, -1 none. */
  of: Int32Array;
  /** The sides (they wear their own colours), or whose row it is. */
  is?: 'team' | 'who';
}

/** Rows on the earth. Degrees are whole ten-millionths (about a centimetre): eight bytes a place, exact enough for a street. */
export interface Places {
  name: string;
  count: number;
  /** Rows read, and those left out because their place could not be read. */
  rows: number;
  skipped: number;
  lat: Int32Array;
  lon: Int32Array;
  /** Metres; null when the rows have no height. */
  alt: Float32Array | null;
  columns: PlaceColumn[];
  categories?: PlaceCategory[];
  /** When each row was, seconds; NaN unknown. */
  time?: Float64Array;
  /** Whose row each is, as the paths are told apart (`path.names`); -1 nobody's. */
  who?: Int32Array;
  /** The country a row says it is in (index into `ids`, -1 none), for rows that are sums over an area; else worked out from the place. */
  country?: { ids: string[]; of: Int16Array };
  /** For rows that are cells of a grid: the finest column size (order) that still shows no pattern of the grid itself. */
  order?: number;
  /** Rows stand for this many source values (raster cells added together): said in the panel. */
  sourceCells?: number;
  /** The values have no unit that can be trusted: only shares and "quiet to busiest" are shown. */
  unitless?: boolean;
  /** Whose row each is and when, for tables of things that move: rows of one name in order of time are a path. */
  path?: { who: Int32Array; names: string[]; time: Float64Array };
  /** Who made the data, and its licence, shown with it. */
  credit?: { text: string; href: string };
}

export const E7 = 1e7;

/** A table by region: rows with a country's or province's code or name. */
export interface RegionTable {
  name: string;
  columns: string[];
  /** The time column's distinct values in order, when there is one (a year); each row then belongs to one. */
  times: string[];
  rows: Array<{ key: string; code?: string; time: number; values: number[] }>;
}

export type TableResult =
  | { kind: 'places'; places: Places; weight: number }
  | { kind: 'regions'; table: RegionTable }
  | { kind: 'shapes'; set: RegionSet; columns: string[] }
  | { kind: 'error'; error: 'noColumns' | 'noRows' | 'notGeoJson' };

const LAT = /^(lat|latitude|breite|breitengrad|y_?lat|lat_?dd)$/i;
const LON = /^(lon|lng|long|longitude|länge|laenge|längengrad|laengengrad|x_?lon|lon_?dd)$/i;
const ALT = /^(alt|altitude|height|elevation|ele|z|höhe|hoehe|alt_?m)$/i;
const PLACE = /^(mgrs|coord|coords|coordinate|coordinates|position|location|place|grid|utm|ort)$/i;
/** The column that weighs a row when none was chosen. */
export const WEIGHT = /^(weight|value|count|w|intensity|amount|n|wert)$/i;
const REGION_CODE = /^(iso|iso_?a?[23]|iso_?code|iso_?alpha_?[23]|alpha_?[23]|code|country_?code|iso_?3166.*|adm0_?a3|region_?code)$/i;
const REGION_NAME = /^(country|country_?name|country_or_area|nation|entity|land|state|province|region|bundesland|geo|geography|location|name|area)$/i;
const TIME = /^(year|jahr|date|datum|time|period|month)$/i;

/** What tells whose row it is, the surest first. */
const WHO = [/^(mmsi|icao24?|icao_?(hex|addr(ess)?)|hex|imo|track_?(id|no|number)|trajectory_?id|trip_?id|vehicle_?id|unit_?id|player_?id|object_?id|entity_?id|device_?id|user_?id)$/i, /^(callsign|flight|registration|vessel_?name|ship_?name|player(_?name)?|unit(_?name)?|vehicle|vessel|ship|aircraft|pilot|name|id)$/i];
const WHEN = /^(time|timestamp|time_?stamp|date_?time|base_?date_?time|datetime(_?utc)?|date_?time_?utc|utc|t|seconds|time_?s|recorded_?at|pos_?time|last_?contact|date)$/i;

/** A moment as seconds: a number as it is (milliseconds since 1970 turned into seconds), or a date and time, taken as UTC when it names no zone. */
export function momentOf(s: string | undefined): number {
  const v = s?.trim() ?? '';
  if (!v) return NaN;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 1e11 ? n / 1000 : n;
  const iso = v.replace(' ', 'T');
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : `${iso}${iso.includes('T') ? '' : 'T00:00:00'}Z`);
  return Number.isFinite(ms) ? ms / 1000 : NaN;
}

/** Most number columns kept: a wide table keeps its first ones. */
const MAX_COLUMNS = 80;
/** And most columns of words. */
const MAX_WORD_COLUMNS = 24;

/** Splits one line of a delimited table, with double quotes. */
export function splitLine(line: string, sep: string): string[] {
  if (!line.includes('"')) return line.split(sep);
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (c === sep && !q) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** A growing column of numbers. */
class Grow {
  a = new Float64Array(1024);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Float64Array {
    return this.a.slice(0, this.n);
  }
}

/** More different words than this in a column are names of single rows, not kinds of rows. */
const MAX_WORDS = 20_000;

/** A growing column of words, each different one kept once. */
class Words {
  private readonly at = new Map<string, number>();
  private readonly of = new Grow();
  /** Too many different ones: given up. */
  private over = false;

  constructor(readonly name: string) {}

  push(word: string): void {
    if (this.over) return;
    const w = word.trim();
    if (!w) return this.of.push(-1);
    let i = this.at.get(w);
    if (i === undefined) {
      if (this.at.size >= MAX_WORDS) {
        this.over = true;
        this.at.clear();
        this.of.a = new Float64Array(0);
        return;
      }
      this.at.set(w, (i = this.at.size));
    }
    this.of.push(i);
  }

  /** The column; null when nearly every row has its own word, or all the same. */
  done(): PlaceCategory | null {
    const n = this.at.size;
    if (this.over || n < 2 || (n > 50 && n > this.of.n / 2)) return null;
    return { name: this.name, labels: [...this.at.keys()], of: Int32Array.from(this.of.a.subarray(0, this.of.n)), is: TEAM.test(this.name) ? 'team' : undefined };
  }
}
const TEAM = /^(team|side|coalition|faction|seite|partei)$/i;

/** The columns of words that are worth a chart. */
const wordsDone = (w: Words[]): PlaceCategory[] | undefined => {
  const c = w.map((x) => x.done()).filter((x): x is PlaceCategory => !!x);
  return c.length ? c : undefined;
};

/** Collects rows into `Places`; every row is kept as it is, none merged. */
export class PlaceSink {
  private readonly la = new Grow();
  private readonly lo = new Grow();
  private readonly al = new Grow();
  private readonly cols: Grow[];
  private high = false;
  rows = 0;
  skipped = 0;

  constructor(private readonly names: string[]) {
    this.cols = names.map(() => new Grow());
  }

  /** One row; false when its place cannot be one. */
  add(lat: number, lon: number, alt: number, value: (column: number) => number): boolean {
    this.rows++;
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 360)) {
      this.skipped++;
      return false;
    }
    this.la.push(lat);
    this.lo.push(lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
    const a = Number.isFinite(alt) ? alt : 0;
    if (a !== 0) this.high = true;
    this.al.push(a);
    for (let c = 0; c < this.cols.length; c++) this.cols[c].push(value(c));
    return true;
  }

  miss(): void {
    this.rows++;
    this.skipped++;
  }

  get count(): number {
    return this.la.n;
  }

  done(name: string): Places {
    const n = this.la.n;
    const lat = new Int32Array(n);
    const lon = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      lat[i] = Math.round(this.la.a[i] * E7);
      lon[i] = Math.round(this.lo.a[i] * E7);
    }
    return {
      name,
      count: n,
      rows: this.rows,
      skipped: this.skipped,
      lat,
      lon,
      alt: this.high ? Float32Array.from(this.al.a.subarray(0, n)) : null,
      columns: this.names.map((c, i) => ({ name: c, data: this.cols[i].done() })),
    };
  }
}

type Text = AsyncIterable<string> | Iterable<string>;

/** A blob's text in pieces, decoded. */
export async function* textOf(blob: Blob): AsyncGenerator<string> {
  const r = blob.stream().pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) return;
    if (value) yield value;
  }
}

/** The lines of a text that comes in pieces. */
async function* linesOf(pieces: Text): AsyncGenerator<string[]> {
  let rest = '';
  for await (const p of pieces) {
    const l = (rest + p).split('\n');
    rest = l.pop()!;
    yield l;
  }
  if (rest) yield [rest];
}

/** Reads a table or GeoJSON, whatever it holds. `progress` is told the characters read. */
export async function readTable(pieces: Text, name: string, progress?: (chars: number) => void): Promise<TableResult> {
  const it = (pieces as AsyncIterable<string>)[Symbol.asyncIterator]?.() ?? (pieces as Iterable<string>)[Symbol.iterator]();
  let first = '';
  let chars = 0;
  const seen = (s: string) => {
    chars += s.length;
    progress?.(chars);
    return s;
  };
  while (!first.trim()) {
    const p = await it.next();
    if (p.done) return { kind: 'error', error: 'noRows' };
    first += seen(p.value as string);
  }
  const all = (async function* () {
    yield first;
    for (;;) {
      const p = await it.next();
      if (p.done) return;
      yield seen(p.value as string);
    }
  })();
  const c = first.trimStart()[0];
  if (c === '{' || c === '[') {
    const parts: string[] = [];
    for await (const p of all) parts.push(p);
    return readJson(parts.join(''), name);
  }
  return readDelimited(all, name);
}

async function readDelimited(pieces: Text, name: string): Promise<TableResult> {
  let head: string[] | null = null;
  let sep = ',';
  let skippedHead = 0;
  let la = -1;
  let lo = -1;
  let pl = -1;
  let al = -1;
  let sink: PlaceSink | null = null;
  let valueCols: number[] = [];
  let table: RegionTable | null = null;
  let code = -1;
  let named = -1;
  let time = -1;
  let who = -1;
  let when = -1;
  let words: Words[] = [];
  let wordCols: number[] = [];
  const names = new Map<string, number>();
  const whose = new Grow();
  const moments = new Grow();
  const times = new Map<string, number>();
  const pending: string[][] = [];
  const num = (s: string | undefined) => {
    if (s === undefined) return NaN;
    const v = s.trim();
    if (v === '') return NaN;
    return Number(sep === ';' ? v.replace(',', '.') : v);
  };
  /** The columns that hold numbers, judged by the first rows. */
  const numeric = (not: number[]) =>
    head!
      .map((_, i) => i)
      .filter((i) => !not.includes(i) && head![i] !== '')
      .filter((i) => {
        let good = 0;
        let bad = 0;
        for (const r of pending) {
          const v = r[i]?.trim();
          if (!v) continue;
          if (Number.isFinite(num(v))) good++;
          else bad++;
        }
        return good > 0 && bad <= good * 0.02;
      })
      .slice(0, MAX_COLUMNS);
  const start = () => {
    if (la >= 0 || pl >= 0) {
      valueCols = numeric([la, lo, pl, al]);
      sink = new PlaceSink(valueCols.map((i) => head![i]));
      wordCols = head!.map((_, i) => i).filter((i) => ![la, lo, pl, al, when, ...valueCols].includes(i) && head![i] !== '' && pending.some((r) => r[i]?.trim())).slice(0, MAX_WORD_COLUMNS);
      words = wordCols.map((i) => new Words(head![i]));
    } else {
      valueCols = numeric([code, named, time]);
      table = { name, columns: valueCols.map((i) => head![i]), times: [], rows: [] };
    }
    for (const r of pending) row(r);
    pending.length = 0;
  };
  const row = (f: string[]) => {
    if (sink) {
      const alt = al >= 0 ? num(f[al]) : 0;
      const value = (c: number) => num(f[valueCols[c]]);
      let taken = false;
      if (la >= 0) taken = sink.add(num(f[la]), num(f[lo]), alt, value);
      else {
        const c = parseCoordinate(f[pl] ?? '');
        if (c) taken = sink.add(c.lat, c.lon, alt, value);
        else sink.miss();
      }
      if (taken) wordCols.forEach((c, k) => words[k].push(f[c] ?? ''));
      if (taken && when >= 0) {
        const key = who >= 0 ? (f[who] ?? '').trim() : '';
        const at = momentOf(f[when]);
        let i = -1;
        if (key && at === at) {
          i = names.get(key) ?? names.size;
          if (i === names.size) names.set(key, i);
        }
        whose.push(i);
        moments.push(at);
      }
      return;
    }
    const t = time >= 0 ? (f[time] ?? '').trim() : '';
    if (!times.has(t)) times.set(t, times.size);
    const key = ((named >= 0 ? f[named] : '') || (code >= 0 ? f[code] : '') || '').trim();
    const cd = code >= 0 ? (f[code] ?? '').trim() : '';
    if (key || cd) table!.rows.push({ key, code: cd || undefined, time: times.get(t)!, values: valueCols.map((i) => num(f[i])) });
  };
  for await (const lines of linesOf(pieces)) {
    for (let line of lines) {
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line.trim()) continue;
      if (!head) {
        line = line.replace(/^\uFEFF/, '');
        sep = line.includes('\t') ? '\t' : (line.match(/;/g)?.length ?? 0) > (line.match(/,/g)?.length ?? 0) ? ';' : ',';
        const cols = splitLine(line, sep).map((c) => c.trim());
        const find = (re: RegExp) => cols.findIndex((c) => re.test(c.replace(/ /g, '_')));
        la = find(LAT);
        lo = find(LON);
        if (la < 0 || lo < 0) la = lo = -1;
        pl = la < 0 ? find(PLACE) : -1;
        al = find(ALT);
        code = find(REGION_CODE);
        named = find(REGION_NAME);
        time = find(TIME);
        when = find(WHEN);
        for (const re of WHO) if (who < 0) who = find(re);
        if (when < 0 || who === when) who = -1;
        // "location" and "place" may hold a country's name: told apart by the first rows below.
        if (la >= 0 || pl >= 0 || ((code >= 0 || named >= 0) && cols.length > 1)) head = cols;
        else if (++skippedHead > 12) return { kind: 'error', error: 'noColumns' };
        continue;
      }
      const f = splitLine(line, sep);
      if (sink || table) row(f);
      else if (pending.push(f) >= 200) {
        settle();
        start();
      }
    }
  }
  if (!head) return { kind: 'error', error: skippedHead > 0 ? 'noColumns' : 'noRows' };
  if (!sink && !table) {
    settle();
    start();
  }
  function settle() {
    if (pl < 0) return;
    const readable = pending.filter((r) => parseCoordinate(r[pl] ?? '')).length;
    if (readable === 0 && named < 0 && REGION_NAME.test(head![pl])) named = pl;
    if (readable === 0 && (named >= 0 || code >= 0)) pl = -1;
  }
  const s = sink as PlaceSink | null;
  if (s) {
    if (!s.count) return { kind: 'error', error: 'noRows' };
    const places = s.done(name);
    // Several rows for each name: paths. One row each is a list of places.
    if (who >= 0 && names.size > 0 && whose.n >= names.size * 3) places.path = { who: Int32Array.from(whose.done()), names: [...names.keys()], time: moments.done() };
    places.categories = wordsDone(words);
    const own = who >= 0 && places.categories?.find((c) => c.name === head![who]);
    if (own) own.is = 'who';
    if (when >= 0) places.time = timeOf(moments);
    return { kind: 'places', places, weight: places.columns.findIndex((c) => WEIGHT.test(c.name)) };
  }
  const t = table as RegionTable | null;
  if (!t || !t.rows.length || !t.columns.length) return { kind: 'error', error: t && t.rows.length ? 'noColumns' : 'noRows' };
  // The times in order, the newest last.
  const order = [...times.keys()].sort((a, b) => (Number(a) - Number(b) || (a < b ? -1 : a > b ? 1 : 0)));
  const to = new Map(order.map((k, i) => [times.get(k)!, i]));
  for (const r of t.rows) r.time = to.get(r.time)!;
  t.times = time >= 0 ? order : [];
  return { kind: 'regions', table: t };
}

/** Rows' moments, when most of them could be read and they differ. */
function timeOf(g: Grow): Float64Array | undefined {
  const t = g.done();
  let good = 0;
  let same = true;
  let first = NaN;
  // Years are numbers of their own, and have a chart as those.
  let years = true;
  for (const v of t) {
    if (v !== v) continue;
    if (!(v >= 1000 && v <= 3000 && v === Math.floor(v))) years = false;
    if (!good++) first = v;
    else if (v !== first) same = false;
  }
  return good * 2 > t.length && !same && !years ? t : undefined;
}

type Json = Record<string, unknown>;

function readJson(text: string, name: string): TableResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { kind: 'error', error: 'notGeoJson' };
  }
  const features: Array<{ g: Json; props: Json }> = [];
  const records: Json[] = [];
  let odd = 0;
  const visit = (o: unknown, props: Json) => {
    if (!o || typeof o !== 'object') {
      odd++;
      return;
    }
    const g = o as Json;
    if (g.type === 'FeatureCollection' && Array.isArray(g.features)) for (const f of g.features) visit(f, {});
    else if (g.type === 'Feature') {
      if (g.geometry) visit(g.geometry, (g.properties as Json) ?? {});
      else odd++;
    } else if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) for (const x of g.geometries) visit(x, props);
    else if (g.coordinates) features.push({ g, props });
    else odd++;
  };
  if (Array.isArray(doc)) {
    for (const r of doc) {
      if (r && typeof r === 'object' && !(r as Json).type) records.push(r as Json);
      else visit(r, {});
    }
  } else visit(doc, {});
  const numbers = (list: Json[], skip: (k: string) => boolean) => {
    const good = new Map<string, number>();
    const bad = new Set<string>();
    for (const p of list) {
      for (const [k, v] of Object.entries(p)) {
        if (skip(k) || v === null || v === '') continue;
        if (typeof v === 'number' || (typeof v === 'string' && Number.isFinite(Number(v)))) good.set(k, (good.get(k) ?? 0) + 1);
        else bad.add(k);
      }
    }
    return [...good.keys()].filter((k) => !bad.has(k)).slice(0, MAX_COLUMNS);
  };
  const val = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  const polys = features.filter((f) => f.g.type === 'Polygon' || f.g.type === 'MultiPolygon');
  const points = features.filter((f) => f.g.type === 'Point' || f.g.type === 'MultiPoint');
  if (polys.length && polys.length >= points.length) {
    const columns = numbers(polys.map((f) => f.props), () => false);
    const regions: Region[] = [];
    const shapes: Float64Array[][][] = [];
    polys.forEach(({ g, props }, i) => {
      const list = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as number[][][][];
      const shape = list
        .map((rings) =>
          rings
            .map((r) => {
              const closed = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];
              const n = closed ? r.length - 1 : r.length;
              const out = new Float64Array(n * 2);
              for (let k = 0; k < n; k++) {
                out[k * 2] = r[k][0];
                out[k * 2 + 1] = r[k][1];
              }
              return out;
            })
            .filter((r) => r.length >= 6),
        )
        .filter((r) => r.length > 0);
      if (!shape.length) return;
      const text = (re: RegExp) => {
        const k = Object.keys(props).find((x) => re.test(x) && typeof props[x] === 'string');
        return k ? String(props[k]) : undefined;
      };
      let w = 180;
      let e = -180;
      let s = 90;
      let n = -90;
      const big = shape.reduce((a, b) => (b[0].length > a[0].length ? b : a))[0];
      for (let k = 0; k < big.length; k += 2) {
        w = Math.min(w, big[k]);
        e = Math.max(e, big[k]);
        s = Math.min(s, big[k + 1]);
        n = Math.max(n, big[k + 1]);
      }
      regions.push({
        id: text(/^(id|code|iso.*)$/i) ?? `shape-${i + 1}`,
        name: text(/^(name|name_?en|title|label|admin|nuts_?name|gen)$/i) ?? text(/name/i) ?? `${name} ${i + 1}`,
        at: [(w + e) / 2, (s + n) / 2],
        values: Object.fromEntries(columns.map((c) => [c, val(props[c])])),
      });
      shapes.push(shape);
    });
    if (regions.length) return { kind: 'shapes', set: { regions, shapes, source: name }, columns };
  }
  const place = (k: string) => LAT.test(k) || LON.test(k) || PLACE.test(k) || ALT.test(k);
  const cols = numbers(records.length ? records : points.map((f) => f.props), records.length ? place : () => false);
  const rows = records.length ? records : points.map((f) => f.props);
  const keys = [...new Set(rows.slice(0, 200).flatMap((r) => Object.keys(r).filter((k) => typeof r[k] === 'string')))];
  const words = keys.filter((k) => !cols.includes(k) && !WHEN.test(k) && !(records.length && place(k))).slice(0, MAX_WORD_COLUMNS).map((k) => new Words(k));
  const when = keys.concat(cols).find((k) => WHEN.test(k));
  const moments = new Grow();
  const say = (r: Json) => {
    for (const w of words) w.push(typeof r[w.name] === 'string' ? (r[w.name] as string) : '');
    if (when) moments.push(momentOf(r[when] === undefined || r[when] === null ? '' : String(r[when])));
  };
  const sink = new PlaceSink(cols);
  for (let i = 0; i < odd + features.length - points.length; i++) sink.miss();
  for (const { g, props } of points) {
    for (const c of (g.type === 'Point' ? [g.coordinates] : g.coordinates) as number[][]) if (sink.add(c[1], c[0], c[2] ?? 0, (k) => val(props[cols[k]]))) say(props);
  }
  for (const r of records) {
    const key = (re: RegExp) => Object.keys(r).find((k) => re.test(k));
    const la = key(LAT);
    const lo = key(LON);
    const value = (k: number) => val(r[cols[k]]);
    if (la && lo) {
      if (sink.add(val(r[la]), val(r[lo]), val(r[key(ALT) ?? ''] ?? 0), value)) say(r);
    } else {
      const pk = key(PLACE);
      const c = pk ? parseCoordinate(String(r[pk])) : null;
      if (!c) sink.miss();
      else if (sink.add(c.lat, c.lon, 0, value)) say(r);
    }
  }
  if (!sink.count) return { kind: 'error', error: sink.rows ? 'noRows' : 'notGeoJson' };
  const places = sink.done(name);
  places.categories = wordsDone(words);
  if (when) places.time = timeOf(moments);
  return { kind: 'places', places, weight: places.columns.findIndex((c) => WEIGHT.test(c.name)) };
}

/**
 * Adds values into the cells of the equal-area grid, each cell's share of each
 * country apart: how a grid with far more values than a page can hold becomes
 * rows, with every total - the whole earth's and each country's - as it was.
 */
export class CellSink {
  private keys = new Float64Array(1 << 16).fill(-1);
  private sums = new Float64Array(1 << 16);
  private ns = new Float64Array(1 << 16);
  private used = 0;

  constructor(readonly order: number) {}

  add(cell: number, country: number, value: number, n = 1): void {
    const key = cell * 1024 + country + 1;
    let at = this.slot(key);
    if (this.keys[at] < 0) {
      if (this.used * 10 > this.keys.length * 6) {
        this.grow();
        at = this.slot(key);
      }
      this.keys[at] = key;
      this.used++;
    }
    this.sums[at] += value;
    this.ns[at] += n;
  }

  private slot(key: number): number {
    const mask = this.keys.length - 1;
    let at = (Math.imul(key % 4294967296, 0x9e3779b1) ^ Math.imul(Math.floor(key / 4294967296) + 1, 0x85ebca6b)) >>> 0;
    at = (at ^ (at >>> 15)) & mask;
    while (this.keys[at] >= 0 && this.keys[at] !== key) at = (at + 1) & mask;
    return at;
  }

  private grow(): void {
    const { keys, sums, ns } = this;
    const cap = keys.length * 2;
    this.keys = new Float64Array(cap).fill(-1);
    this.sums = new Float64Array(cap);
    this.ns = new Float64Array(cap);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] < 0) continue;
      const at = this.slot(keys[i]);
      this.keys[at] = keys[i];
      this.sums[at] = sums[i];
      this.ns[at] = ns[i];
    }
  }

  /** The same sums in cells twice as wide. */
  coarser(): CellSink {
    const out = new CellSink(this.order - 1);
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i];
      if (key < 0) continue;
      out.add(Math.floor(key / 4096), (key % 1024) - 1, this.sums[i], this.ns[i]);
    }
    return out;
  }

  get size(): number {
    return this.used;
  }

  /** The cells in key order: cell, country (-1 none), sum and what went in as `n` (how many values, or seconds). */
  entries(): { cell: Float64Array; country: Int16Array; sum: Float64Array; n: Float64Array } {
    const at = new Uint32Array(this.used);
    let k = 0;
    for (let i = 0; i < this.keys.length; i++) if (this.keys[i] >= 0) at[k++] = i;
    at.sort((a, b) => this.keys[a] - this.keys[b]);
    const cell = new Float64Array(k);
    const country = new Int16Array(k);
    const sum = new Float64Array(k);
    const n = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      const key = this.keys[at[i]];
      cell[i] = Math.floor(key / 1024);
      country[i] = (key % 1024) - 1;
      sum[i] = this.sums[at[i]];
      n[i] = this.ns[at[i]];
    }
    return { cell, country, sum, n };
  }

  places(name: string, column: string, ids: string[]): Places {
    return cellPlaces(this.order, this.entries(), name, column, ids);
  }
}

/** Cells of the grid as rows, each at its cell's middle. */
export function cellPlaces(order: number, e: { cell: Float64Array; country: Int16Array; sum: Float64Array }, name: string, column: string, ids: string[]): Places {
  const n = e.cell.length;
  const lat = new Int32Array(n);
  const lon = new Int32Array(n);
  const c: [number, number] = [0, 0];
  for (let i = 0; i < n; i++) {
    cellCentre(order, e.cell[i], c);
    lat[i] = Math.round(c[0] * E7);
    lon[i] = Math.round(c[1] * E7);
  }
  return { name, count: n, rows: n, skipped: 0, lat, lon, alt: null, columns: [{ name: column, data: e.sum }], country: { ids, of: e.country }, order };
}

export { cellOf };
