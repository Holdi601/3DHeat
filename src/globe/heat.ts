/**
 * Heat on the globe from any coordinates: points (latitude, longitude,
 * height, weight) from a table or GeoJSON file, or from the loaded data
 * when it is placed on the earth.
 *
 * Each point is a smooth bump `w (1 - (d/r)^2)^2` of radius `r` metres on the
 * ground, summed where they overlap, and divided by the highest such sum
 * anywhere (`maxDensity`, worked out on the CPU once per radius with the same
 * kernel). So a colour means the same density at every zoom: zooming changes
 * how large a spot is on screen, never how hot it reads. Far out, where a
 * bump would be smaller than `MIN_PX` pixels, it is drawn that large with its
 * weight thinned by the area gained, so the total stays the same and nothing
 * vanishes between pixels.
 */

import { geodeticToEcef, splitDouble, type Ellipsoid, type Vec3d } from './geodesy';
import { parseCoordinate } from './coords';

export interface HeatPoints {
  count: number;
  lat: Float64Array;
  lon: Float64Array;
  alt: Float32Array;
  weight: Float32Array;
  /** Rows read, before merging points closer than a metre or so. */
  rows: number;
  /** Rows skipped because their place could not be read. */
  skipped: number;
  /** What they came from, for the panel. */
  name: string;
}

/** Smallest a bump is drawn, pixels. */
export const MIN_PX = 1.5;

/** The kernel at `d` over the radius `r`. */
export const kernel = (d: number, r: number) => {
  const q = (d * d) / (r * r);
  return q >= 1 ? 0 : (1 - q) * (1 - q);
};

/**
 * What one point adds at `d` metres, as drawn: `pixelScale / distance`
 * pixels a metre at the point. Mirrors the shader (src/globe/gl.ts heat).
 */
export function splatValue(weight: number, d: number, r: number, distance: number, pixelScale: number, minPx = MIN_PX): number {
  const rPx = (r * pixelScale) / distance;
  if (rPx >= minPx) return weight * kernel(d, r);
  const rEff = (minPx * distance) / pixelScale;
  const k = rPx / minPx;
  return weight * k * k * kernel(d, rEff);
}

/** Seven floats a point for the GPU: the position's high and low halves (ECEF), and the weight. */
export function packPoints(el: Ellipsoid, p: HeatPoints): Float32Array {
  const out = new Float32Array(p.count * 7);
  const v: Vec3d = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    geodeticToEcef(el, p.lat[i], p.lon[i], p.alt[i], v);
    const o = i * 7;
    for (let k = 0; k < 3; k++) {
      const [hi, lo] = splitDouble(v[k]);
      out[o + k] = hi;
      out[o + 3 + k] = lo;
    }
    out[o + 6] = p.weight[i];
  }
  return out;
}

const M_PER_DEG = 111_320;

/**
 * A radius that suits the points: about a two-hundredth of their extent, and
 * wide enough that a spot holds a few points where they are spread evenly
 * (so a dense cloud reads as a smooth field, not as grain); 2 m to 200 km.
 */
export function autoRadius(p: HeatPoints): number {
  if (!p.count) return 1000;
  let s = Infinity;
  let n = -Infinity;
  let w = Infinity;
  let e = -Infinity;
  for (let i = 0; i < p.count; i++) {
    s = Math.min(s, p.lat[i]);
    n = Math.max(n, p.lat[i]);
    w = Math.min(w, p.lon[i]);
    e = Math.max(e, p.lon[i]);
  }
  const midLat = ((s + n) / 2) * (Math.PI / 180);
  const diag = Math.hypot((n - s) * M_PER_DEG, (e - w) * M_PER_DEG * Math.cos(midLat));
  const w2 = (e - w) * M_PER_DEG * Math.cos(midLat);
  const h2 = (n - s) * M_PER_DEG;
  const spacing = Math.sqrt(Math.max(1, w2 * h2) / p.count);
  return Math.max(2, Math.min(200_000, Math.max(diag / 200, spacing * 4)));
}

/**
 * The highest sum of bumps anywhere, by the same kernel: every point spread
 * onto a grid of half-radius cells round it. Slices of `step` points, with a
 * `pause` between them so a large set never holds up a frame.
 */
export async function maxDensity(p: HeatPoints, r: number, pause: () => Promise<void> = () => Promise.resolve(), step = 50_000): Promise<number> {
  const cell = r / 2;
  const grid = new Map<number, number>();
  let best = 0;
  const reach = 2;
  for (let i = 0; i < p.count; i++) {
    if (i && i % step === 0) await pause();
    const cos = Math.max(0.01, Math.cos(p.lat[i] * (Math.PI / 180)));
    const y = p.lat[i] * M_PER_DEG;
    const x = p.lon[i] * M_PER_DEG * cos;
    const cy = Math.round(y / cell);
    const cx = Math.round(x / cell);
    const w = p.weight[i];
    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        const gx = cx + di;
        const gy = cy + dj;
        const k = kernel(Math.hypot(gx * cell - x, gy * cell - y), r);
        if (k <= 0) continue;
        const key = gy * 67_108_864 + gx;
        const v = (grid.get(key) ?? 0) + w * k;
        grid.set(key, v);
        if (v > best) best = v;
      }
    }
  }
  return best;
}

/** Points closer than this (degrees, about a metre) are one, their weights added (at the first one's height). */
const MERGE = 0.00001;

/** Collects points, merging those within a metre or so. */
export class PointSink {
  private readonly cells = new Map<number, number>();
  private lat: number[] = [];
  private lon: number[] = [];
  private alt: number[] = [];
  private w: number[] = [];
  rows = 0;
  skipped = 0;

  /** One point; which spot it is part of, -1 when it cannot be one. */
  add(lat: number, lon: number, alt: number, weight: number): number {
    this.rows++;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !(weight > 0) || !Number.isFinite(weight)) {
      this.skipped++;
      return -1;
    }
    const a = Number.isFinite(alt) ? alt : 0;
    const key = (Math.round(lat / MERGE) + 9_000_000) * 36_000_001 + (Math.round(lon / MERGE) + 18_000_000);
    const at = this.cells.get(key);
    if (at !== undefined) {
      this.w[at] += weight;
      return at;
    }
    this.cells.set(key, this.lat.length);
    this.lat.push(lat);
    this.lon.push(lon);
    this.alt.push(a);
    this.w.push(weight);
    return this.lat.length - 1;
  }

  /** Counts a row that was not a place at all. */
  miss(): void {
    this.rows++;
    this.skipped++;
  }

  done(name: string): HeatPoints {
    return {
      count: this.lat.length,
      lat: Float64Array.from(this.lat),
      lon: Float64Array.from(this.lon),
      alt: Float32Array.from(this.alt),
      weight: Float32Array.from(this.w),
      rows: this.rows,
      skipped: this.skipped,
      name,
    };
  }
}

const LAT = /^(lat|latitude|breite|y_?lat)$/i;
const LON = /^(lon|lng|long|longitude|länge|laenge|x_?lon)$/i;
const ALT = /^(alt|altitude|height|elevation|ele|z|höhe|hoehe)$/i;
const WEIGHT = /^(weight|value|count|w|intensity|amount|n|wert)$/i;
const PLACE = /^(mgrs|coord|coords|coordinate|coordinates|position|location|place|grid|utm|ort)$/i;

/** Splits one line of a delimited table, with double quotes. */
function splitLine(line: string, sep: string): string[] {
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

export interface ParseResult {
  points: HeatPoints | null;
  /** Why nothing could be read, for the panel; empty when points were read. */
  error: '' | 'noColumns' | 'noRows' | 'notGeoJson';
}

/**
 * A table (comma, semicolon or tab separated, a header row first) with
 * latitude and longitude columns, or one column of places in any form
 * `parseCoordinate` reads (MGRS, UTM, degrees); an optional height and
 * weight column. Or GeoJSON with Point / MultiPoint features (a `weight` or
 * `value` property weighs them). `pause` is awaited between slices.
 */
export async function parseHeatText(text: string, name: string, pause: () => Promise<void> = () => Promise.resolve()): Promise<ParseResult> {
  const head = text.trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return parseGeoJson(head, name);
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim().length > 0);
  if (first < 0) return { points: null, error: 'noRows' };
  const h = lines[first];
  const sep = h.includes('\t') ? '\t' : (h.match(/;/g)?.length ?? 0) > (h.match(/,/g)?.length ?? 0) ? ';' : ',';
  const cols = splitLine(h, sep).map((c) => c.trim().replace(/^﻿/, ''));
  const find = (re: RegExp) => cols.findIndex((c) => re.test(c));
  const la = find(LAT);
  const lo = find(LON);
  const pl = find(PLACE);
  const al = find(ALT);
  const we = find(WEIGHT);
  if ((la < 0 || lo < 0) && pl < 0) return { points: null, error: 'noColumns' };
  const sink = new PointSink();
  const num = (s: string | undefined) => (s === undefined || s.trim() === '' ? NaN : Number(sep !== ',' ? s.replace(',', '.') : s));
  for (let i = first + 1; i < lines.length; i++) {
    if ((i & 0x7fff) === 0) await pause();
    const line = lines[i];
    if (!line.trim()) continue;
    const f = splitLine(line, sep);
    const w = we >= 0 ? num(f[we]) : 1;
    const alt = al >= 0 ? num(f[al]) : 0;
    if (la >= 0 && lo >= 0) sink.add(num(f[la]), num(f[lo]), alt, Number.isFinite(w) ? w : 1);
    else {
      const c = parseCoordinate(f[pl] ?? '');
      if (c) sink.add(c.lat, c.lon, alt, Number.isFinite(w) ? w : 1);
      else sink.miss();
    }
  }
  const points = sink.done(name);
  return points.count ? { points, error: '' } : { points: null, error: 'noRows' };
}

function parseGeoJson(text: string, name: string): ParseResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { points: null, error: 'notGeoJson' };
  }
  const sink = new PointSink();
  const weightOf = (props: unknown) => {
    if (!props || typeof props !== 'object') return 1;
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) if (WEIGHT.test(k) && typeof v === 'number') return v;
    return 1;
  };
  const visit = (o: unknown, props: unknown) => {
    if (!o || typeof o !== 'object') return;
    const g = o as { type?: string; coordinates?: unknown; features?: unknown[]; geometry?: unknown; properties?: unknown; geometries?: unknown[] };
    if (g.type === 'FeatureCollection' && Array.isArray(g.features)) for (const f of g.features) visit(f, null);
    else if (g.type === 'Feature') visit(g.geometry, g.properties);
    else if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) for (const x of g.geometries) visit(x, props);
    else if (g.type === 'Point' && Array.isArray(g.coordinates)) {
      const [lon, lat, alt] = g.coordinates as number[];
      sink.add(lat, lon, alt ?? 0, weightOf(props));
    } else if (g.type === 'MultiPoint' && Array.isArray(g.coordinates)) {
      for (const c of g.coordinates as number[][]) sink.add(c[1], c[0], c[2] ?? 0, weightOf(props));
    } else if (g.type) sink.miss();
  };
  if (Array.isArray(doc)) {
    // An array of records with latitude and longitude fields.
    for (const r of doc) {
      if (!r || typeof r !== 'object') {
        sink.miss();
        continue;
      }
      const rec = r as Record<string, unknown>;
      const key = (re: RegExp) => Object.keys(rec).find((k) => re.test(k));
      const la = key(LAT);
      const lo = key(LON);
      if (la && lo) sink.add(Number(rec[la]), Number(rec[lo]), Number(rec[key(ALT) ?? ''] ?? 0), Number(rec[key(WEIGHT) ?? ''] ?? 1));
      else {
        const pk = key(PLACE);
        const c = pk ? parseCoordinate(String(rec[pk])) : null;
        if (c) sink.add(c.lat, c.lon, 0, Number(rec[key(WEIGHT) ?? ''] ?? 1));
        else sink.miss();
      }
    }
  } else visit(doc, null);
  const points = sink.done(name);
  return points.count ? { points, error: '' } : { points: null, error: points.rows ? 'noRows' : 'notGeoJson' };
}
