/**
 * Paths on the World map (aircraft, ships, vehicles, players), as the data
 * worker holds them: which are kept by the filter, how much path lies in
 * every cell, and the same paths thinned for each distance and laid out for
 * the GPU (`tracksGl.ts`).
 */

import { airlineOf } from './airlines';
import { cellCentre, cellOf, cellSize } from './cells';
import { WGS84 } from './geodesy';
import { cellPlaces, CellSink, E7, type Places } from './places';
import type { RegionIndex } from './regions';
import { GAP, GROUND, metresBetween, NO_HEIGHT, SOURCES, thin, type LegBatch, type Source } from './traces';

export interface TrackFilter {
  /** Lowest and highest height, metres; null: every height, also unknown ones. */
  alt: [number, number] | null;
  /** Also what moves on the ground. */
  ground: boolean;
  /** Types and airlines kept; none: all. */
  types: string[];
  airlines: string[];
  /** Hours of the day (UTC), from and to; from after to goes through midnight. */
  hours: [number, number] | null;
  sources: Source[];
  /** Beginning of the callsign, registration, address or label. */
  text: string;
}

export const EVERY_TRACK: TrackFilter = { alt: null, ground: true, types: [], airlines: [], hours: null, sources: [], text: '' };
export const filtersTracks = (f: TrackFilter) => !!f.alt || !f.ground || f.types.length > 0 || f.airlines.length > 0 || !!f.hours || f.sources.length > 0 || f.text.trim() !== '';

export interface TrackCount {
  key: string;
  legs: number;
}

/** What the charts say of the paths (`TrackSet.counts`). */
export interface TrackCounts {
  /** Flights kept by everything set. */
  legs: number;
  types: TrackCount[];
  airlines: TrackCount[];
  /** Kilometres by hour of the day (UTC), and by height in steps of a kilometre; the last step is everything above. */
  byHour: number[];
  byHeight: number[];
}

export interface TracksInfo {
  legs: number;
  crafts: number;
  /** Positions read, those unusable, and those kept after thinning. */
  read: number;
  bad: number;
  points: number;
  /** Metres the kept paths may be off the full ones. */
  tolerance: number;
  /** Seconds since 1970 the points' times count from; first and last moment, the same way. */
  base: number;
  from: number;
  to: number;
  types: TrackCount[];
  airlines: TrackCount[];
  /** Kilometres of path by hour of the day (UTC), and by height in steps of a kilometre; the last step is everything above. */
  byHour: number[];
  byHeight: number[];
  /** The rows are aircraft: airlines, types and heights mean something. */
  air: boolean;
}

/** A run of points drawn together: a piece of the earth. */
export interface TrackGroup {
  first: number;
  count: number;
  centre: [number, number, number];
  reach: number;
}

/** Bytes a point takes on the GPU: its place from the group's middle (3 floats), height and gap, time, leg. */
export const POINT_BYTES = 24;
/** Marks the last point of a run: nothing is drawn from it to the next. */
export const LAST = 0x80000000;

export interface TrackLevel {
  level: number;
  tolerance: number;
  /** Floats and whole numbers in one block. */
  points: ArrayBuffer;
  groups: TrackGroup[];
  count: number;
}

/** How much coarser each level is than the one before. */
export const LEVEL_STEP = 4;
export const LEVELS = 5;

const DEG = Math.PI / 180;
/** Straight pieces longer than this get points in between along the great circle, metres. */
const LONG = 250_000;

export class TrackSet {
  readonly lat: Int32Array;
  readonly lon: Int32Array;
  readonly alt: Int16Array;
  readonly time: Uint32Array;
  readonly gap: Uint16Array;
  readonly starts: Uint32Array;
  readonly craft: Uint32Array;
  readonly labels: string[] = [];
  readonly source: Uint8Array;
  readonly crafts: LegBatch['crafts'] = [];
  readonly type: Uint16Array;
  readonly airline: Uint16Array;
  readonly types: string[] = [''];
  readonly airlines: string[] = [''];
  /** Seconds since 1970 the times count from. */
  readonly base: number;
  private read = 0;
  private bad = 0;

  constructor(
    batches: LegBatch[],
    readonly tolerance: number,
    readonly air: boolean,
  ) {
    const n = batches.reduce((a, b) => a + b.lat.length, 0);
    const legs = batches.reduce((a, b) => a + b.craft.length, 0);
    this.lat = new Int32Array(n);
    this.lon = new Int32Array(n);
    this.alt = new Int16Array(n);
    this.time = new Uint32Array(n);
    this.gap = new Uint16Array(n);
    this.starts = new Uint32Array(legs + 1);
    this.craft = new Uint32Array(legs);
    this.source = new Uint8Array(legs);
    this.type = new Uint16Array(legs);
    this.airline = new Uint16Array(legs);
    this.base = batches.reduce((a, b) => (b.lat.length ? Math.min(a, b.base) : a), Infinity);
    if (!Number.isFinite(this.base)) this.base = 0;
    const typeAt = new Map([['', 0]]);
    const lineAt = new Map([['', 0]]);
    const id = (m: Map<string, number>, list: string[], key: string) => {
      let i = m.get(key);
      if (i === undefined && list.length < 65_535) {
        m.set(key, (i = list.length));
        list.push(key);
      }
      return i ?? 0;
    };
    let p = 0;
    let l = 0;
    for (const b of batches) {
      this.lat.set(b.lat, p);
      this.lon.set(b.lon, p);
      this.alt.set(b.alt, p);
      this.gap.set(b.gap, p);
      const shift = Math.round((b.base - this.base) * 10);
      for (let i = 0; i < b.time.length; i++) this.time[p + i] = b.time[i] + shift;
      const crafts0 = this.crafts.length;
      for (const c of b.crafts) this.crafts.push(c);
      for (let i = 0; i < b.craft.length; i++, l++) {
        this.starts[l] = p + b.starts[i];
        this.craft[l] = crafts0 + b.craft[i];
        this.source[l] = b.source[i];
        this.labels.push(b.labels[i]);
        this.type[l] = id(typeAt, this.types, b.crafts[b.craft[i]].type ?? '');
        this.airline[l] = air ? id(lineAt, this.airlines, airlineOf(b.labels[i])) : 0;
      }
      p += b.lat.length;
      this.read += b.read;
      this.bad += b.bad;
    }
    this.starts[legs] = n;
  }

  get legs(): number {
    return this.craft.length;
  }
  get points(): number {
    return this.lat.length;
  }

  /** Metres of every piece, by its first point; worked out once. */
  private metres: Float32Array | null = null;
  /** The cell each point lies in, for the size asked last. */
  private cellAt: { order: number; of: Uint32Array | Float64Array } | null = null;

  private lengths(): Float32Array {
    if (this.metres) return this.metres;
    const m = new Float32Array(this.points);
    for (let i = 0; i + 1 < m.length; i++) {
      const dla = (this.lat[i + 1] - this.lat[i]) / E7;
      const dlo = (this.lon[i + 1] - this.lon[i]) / E7;
      if (Math.abs(dla) < 0.25 && Math.abs(dlo) < 0.25 && Math.abs(this.lat[i]) < 80e7) {
        const x = dlo * Math.cos((this.lat[i] / E7 + dla / 2) * DEG);
        m[i] = Math.sqrt(dla * dla + x * x) * DEG * 6_371_009;
      } else m[i] = metresBetween(this.lat[i] / E7, this.lon[i] / E7, this.lat[i + 1] / E7, this.lon[i + 1] / E7);
    }
    return (this.metres = m);
  }

  private cellsOf(order: number): Uint32Array | Float64Array {
    if (this.cellAt?.order === order) return this.cellAt.of;
    const of = order <= 14 ? new Uint32Array(this.points) : new Float64Array(this.points);
    for (let i = 0; i < of.length; i++) of[i] = cellOf(order, this.lat[i] / E7, this.lon[i] / E7);
    this.cellAt = { order, of };
    return of;
  }

  /** Runs over every piece of path: its two points, metres and seconds. Pieces over a gap are among them, with the gap's seconds. */
  private pieces(mask: Uint8Array | null, each: (a: number, leg: number, metres: number, seconds: number) => void): void {
    const m = this.lengths();
    for (let l = 0; l < this.legs; l++) {
      if (mask && !mask[l]) continue;
      const end = this.starts[l + 1] - 1;
      for (let i = this.starts[l]; i < end; i++) {
        each(i, l, m[i], (this.time[i + 1] - this.time[i]) / 10);
      }
    }
  }

  info(gapLimit: number): TracksInfo {
    const count = (of: Uint16Array, names: string[]): TrackCount[] => {
      const n = new Float64Array(names.length);
      for (const x of of) n[x]++;
      return names
        .map((key, i) => ({ key, legs: n[i] }))
        .filter((x) => x.key && x.legs)
        .sort((a, b) => b.legs - a.legs || (a.key < b.key ? -1 : 1));
    };
    const byHour = new Array<number>(24).fill(0);
    const byHeight = new Array<number>(16).fill(0);
    let from = Infinity;
    let to = -Infinity;
    for (const t of this.time) {
      if (t < from) from = t;
      if (t > to) to = t;
    }
    const day0 = this.base % 86_400;
    this.pieces(null, (i, _, m) => {
      if (this.gap[i + 1] > gapLimit) return;
      byHour[Math.floor(((day0 + (this.time[i] + this.time[i + 1]) / 20) % 86_400) / 3600)] += m / 1000;
      const h = this.heightOf(i);
      if (h > NO_HEIGHT) byHeight[Math.max(0, Math.min(15, Math.floor(h / 1000)))] += m / 1000;
    });
    const at = (t: number) => this.base + (Number.isFinite(t) ? t / 10 : 0);
    return { legs: this.legs, crafts: this.crafts.length, read: this.read, bad: this.bad, points: this.points, tolerance: this.tolerance, base: this.base, from: at(from), to: at(to), types: count(this.type, this.types), airlines: count(this.airline, this.airlines), byHour, byHeight, air: this.air };
  }

  /** The height of a piece's middle, metres: 0 on the ground, NO_HEIGHT unknown. */
  private heightOf(i: number): number {
    const a = this.alt[i];
    const b = this.alt[i + 1];
    if (a <= GROUND && b <= GROUND) return a === GROUND || b === GROUND ? 0 : NO_HEIGHT;
    if (a === NO_HEIGHT) return Math.max(0, b);
    if (b === NO_HEIGHT) return Math.max(0, a);
    return ((a === GROUND ? 0 : a) + (b === GROUND ? 0 : b)) / 2;
  }

  /** The legs the filter keeps by who flew: heights, hours and gaps cut the pieces of a leg and are applied to those. */
  mask(f: TrackFilter): Uint8Array {
    const out = new Uint8Array(this.legs).fill(1);
    const types = new Set(f.types);
    const lines = new Set(f.airlines);
    const sources = new Set(f.sources.map((s) => SOURCES.indexOf(s)));
    const q = f.text.trim().toUpperCase();
    for (let l = 0; l < out.length; l++) {
      if (types.size && !types.has(this.types[this.type[l]])) out[l] = 0;
      else if (lines.size && !lines.has(this.airlines[this.airline[l]])) out[l] = 0;
      else if (sources.size && !sources.has(this.source[l])) out[l] = 0;
      else if (q) {
        const c = this.crafts[this.craft[l]];
        if (![this.labels[l], c.registration, c.id].some((x) => x?.toUpperCase().startsWith(q))) out[l] = 0;
      }
    }
    return out;
  }

  /** Whether the filter keeps a piece, by height, hour and gap; the same rule as the shader's (`tracksGl.ts`). */
  private kept(i: number, f: TrackFilter, gapLimit: number): boolean {
    if (this.gap[i + 1] > gapLimit) return false;
    if (!f.ground && this.alt[i] === GROUND && this.alt[i + 1] === GROUND) return false;
    if (f.alt) {
      const h = this.heightOf(i);
      if (h === NO_HEIGHT || h < f.alt[0] || h > f.alt[1]) return false;
    }
    if (f.hours) {
      const h = (((this.base % 86_400) + (this.time[i] + this.time[i + 1]) / 20) % 86_400) / 3600;
      const [a, b] = f.hours;
      if (a <= b ? h < a || h >= b : h < a && h >= b) return false;
    }
    return true;
  }

  /**
   * The paths counted for the charts: flights of each type and airline, and
   * kilometres in each hour of the day and each kilometre of height. Each
   * count leaves its own part of the filter out, so what is picked in it can
   * be changed. `inside` keeps to an area: every piece is looked at along
   * itself, in steps of `step` metres at most and coarser when there is a lot
   * of path.
   */
  counts(f: TrackFilter, gapLimit: number, inside: ((lat: number, lon: number) => boolean) | null, step = 2000): TrackCounts {
    const all: TrackFilter = { ...f, types: [], airlines: [], hours: null, alt: null };
    const mask = this.mask(all);
    const types = new Set(f.types);
    const lines = new Set(f.airlines);
    const T = Float64Array.from(this.types, (x) => (types.size && !types.has(x) ? 1 : 0));
    const A = Float64Array.from(this.airlines, (x) => (lines.size && !lines.has(x) ? 2 : 0));
    const byType = new Float64Array(this.types.length);
    const byLine = new Float64Array(this.airlines.length);
    const byHour = new Array<number>(24).fill(0);
    const byHeight = new Array<number>(16).fill(0);
    const day0 = this.base % 86_400;
    let by = step;
    if (inside) {
      let whole = 0;
      this.pieces(mask, (_i, _l, m) => void (whole += m));
      by = Math.max(step, whole / 8e6);
    }
    let leg = -1;
    let typed = false;
    let lined = false;
    let legs = 0;
    let kept = false;
    this.pieces(mask, (i, l, m) => {
      if (l !== leg) {
        leg = l;
        typed = lined = kept = false;
      }
      if (!this.kept(i, all, gapLimit)) return;
      const h = this.heightOf(i);
      const hour = (((day0 + (this.time[i] + this.time[i + 1]) / 20) % 86_400) / 3600);
      const [a, b] = f.hours ?? [0, 24];
      const off = T[this.type[l]] | A[this.airline[l]] | (f.hours && (a <= b ? hour < a || hour >= b : hour < a && hour >= b) ? 4 : 0) | (f.alt && (h === NO_HEIGHT || h < f.alt[0] || h > f.alt[1]) ? 8 : 0);
      // More than one part leaves it out: it is in none of the counts.
      if (off & (off - 1)) return;
      const share = inside ? this.shareInside(i, m, by, inside) : 1;
      if (!share) return;
      if (!(off & ~1) && !typed) {
        typed = true;
        byType[this.type[l]]++;
      }
      if (!(off & ~2) && !lined) {
        lined = true;
        byLine[this.airline[l]]++;
      }
      if (!off && !kept) {
        kept = true;
        legs++;
      }
      if (!(off & ~4)) byHour[Math.floor(hour)] += (m * share) / 1000;
      if (!(off & ~8) && h > NO_HEIGHT) byHeight[Math.max(0, Math.min(15, Math.floor(h / 1000)))] += (m * share) / 1000;
    });
    const list = (n: Float64Array, names: string[]) =>
      names
        .map((key, i) => ({ key, legs: n[i] }))
        .filter((x) => x.key && x.legs)
        .sort((x, y) => y.legs - x.legs || (x.key < y.key ? -1 : 1));
    return { legs, types: list(byType, this.types), airlines: list(byLine, this.airlines), byHour, byHeight };
  }

  /** How much of a piece lies in an area, 0 to 1. */
  private shareInside(i: number, metres: number, step: number, inside: (lat: number, lon: number) => boolean): number {
    const k = Math.max(1, Math.min(2000, Math.ceil(metres / step)));
    const la = this.lat[i] / E7;
    const lo = this.lon[i] / E7;
    const dla = this.lat[i + 1] / E7 - la;
    let dlo = this.lon[i + 1] / E7 - lo;
    if (dlo > 180) dlo -= 360;
    else if (dlo < -180) dlo += 360;
    const far = metres > 60_000 || Math.abs(la) > 85;
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    if (far) {
      unit(la, lo, a);
      unit(la + dla, lo + dlo, b);
    }
    let n = 0;
    for (let j = 0; j < k; j++) {
      const t = (j + 0.5) / k;
      let y = la + dla * t;
      let x = lo + dlo * t;
      if (far) {
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        y = Math.atan2(p[2], Math.hypot(p[0], p[1])) / DEG;
        x = Math.atan2(p[1], p[0]) / DEG;
      } else if (x > 180) x -= 360;
      else if (x < -180) x += 360;
      if (inside(y, x)) n++;
    }
    return n / k;
  }

  /** Which of the summary's bands of height a piece is in (`days.ts`); unknown heights in the lowest. */
  private bandOf(i: number): number {
    const h = this.heightOf(i);
    if (h === NO_HEIGHT) return 0;
    return h < 1000 ? 0 : h < 3000 ? 1 : h < 6000 ? 2 : h < 9000 ? 3 : 4;
  }

  /**
   * The kept path in every cell of the grid, each country's part apart, as
   * rows: kilometres, and hours spent. Each piece is shared out along itself
   * in steps of a third of a cell, so the sum is the paths' whole length.
   */
  cells(order: number, f: TrackFilter, gapLimit: number, name: string, column: { km: string; hours: string }, index: RegionIndex | null, band: number | null = null): Places {
    const sink = new CellSink(order);
    const step = cellSize(order) / 3;
    const mask = this.mask(f);
    const at = this.cellsOf(order);
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    this.pieces(mask, (i, _, m, s) => {
      if (!this.kept(i, f, gapLimit) || (band !== null && this.bandOf(i) !== band)) return;
      // Within one cell: all of it goes there.
      const k = at[i] === at[i + 1] && m < step * 3 ? 1 : Math.max(1, Math.min(4000, Math.ceil(m / step)));
      const la = this.lat[i] / E7;
      const lo = this.lon[i] / E7;
      let dla = this.lat[i + 1] / E7 - la;
      let dlo = this.lon[i + 1] / E7 - lo;
      const far = m > 60_000 || Math.abs(la) > 85;
      if (far) {
        unit(la, lo, a);
        unit(la + dla, lo + dlo, b);
      } else {
        if (dlo > 180) dlo -= 360;
        else if (dlo < -180) dlo += 360;
      }
      for (let j = 0; j < k; j++) {
        const t = (j + 0.5) / k;
        let y: number;
        let x: number;
        if (far) {
          // Along the great circle: over the date line and the poles too.
          const px = a[0] + (b[0] - a[0]) * t;
          const py = a[1] + (b[1] - a[1]) * t;
          const pz = a[2] + (b[2] - a[2]) * t;
          y = Math.atan2(pz, Math.hypot(px, py)) / DEG;
          x = Math.atan2(py, px) / DEG;
        } else {
          y = la + dla * t;
          x = lo + dlo * t;
          if (x > 180) x -= 360;
          else if (x < -180) x += 360;
        }
        sink.add(k === 1 ? at[i] : cellOf(order, y, x), index ? index.at(y, x) : -1, m / k / 1000, s / k);
      }
    });
    const e = sink.entries();
    const p = cellPlaces(order, e, name, column.km, index?.set.regions.map((r) => r.id) ?? []);
    p.columns.push({ name: column.hours, data: Float64Array.from(e.n, (x) => x / 3600) });
    p.sourceCells = this.points;
    return p;
  }

  private levels: Array<{ lat: Int32Array; lon: Int32Array; alt: Int16Array; time: Uint32Array; gap: Uint16Array; starts: Uint32Array }> = [];

  /** The paths thinned for a level: four times the distance of the one before, itself thinned from that. */
  private thinned(level: number) {
    if (level === 0) return this;
    const have = this.levels[level];
    if (have) return have;
    const from = this.thinned(level - 1);
    const tolerance = this.tolerance * LEVEL_STEP ** level;
    // Gaps stay gaps; short ones matter less from far away.
    const least = level > 1 ? 300 : GAP;
    const n = from.lat.length;
    const keep = new Uint8Array(n);
    const fixed = new Uint8Array(n);
    const starts = new Uint32Array(this.legs + 1);
    const t = { t: from.time, lat: new Float64Array(n), lon: new Float64Array(n), alt: new Float64Array(n) };
    let h = 0;
    for (let i = 0; i < n; i++) {
      t.lat[i] = from.lat[i] / E7;
      t.lon[i] = from.lon[i] / E7;
      if (from.alt[i] > GROUND) h = from.alt[i];
      t.alt[i] = from.alt[i] === GROUND ? 0 : h;
      if (from.gap[i] > least) fixed[i] = fixed[i - 1] = 1;
    }
    let k = 0;
    for (let l = 0; l < this.legs; l++) {
      if (from.starts[l + 1] - 1 > from.starts[l]) thin(t, from.starts[l], from.starts[l + 1] - 1, tolerance, keep, fixed);
      starts[l] = k;
      for (let i = from.starts[l]; i < from.starts[l + 1]; i++) if (keep[i]) k++;
    }
    starts[this.legs] = k;
    const out = { lat: new Int32Array(k), lon: new Int32Array(k), alt: new Int16Array(k), time: new Uint32Array(k), gap: new Uint16Array(k), starts };
    for (let i = 0, o = 0; i < n; i++) {
      if (!keep[i]) continue;
      out.lat[o] = from.lat[i];
      out.lon[o] = from.lon[i];
      out.alt[o] = from.alt[i];
      out.time[o] = from.time[i];
      out.gap[o++] = from.gap[i] > least ? from.gap[i] : 0;
    }
    return (this.levels[level] = out);
  }

  /** One level laid out for the GPU: runs of points, those of one part of the earth together. */
  level(level: number): TrackLevel {
    const p = this.thinned(level);
    const order = Math.max(1, 4 - level);
    const n = p.lat.length;
    // Which part each piece belongs to: by its first point.
    const part = new Uint16Array(n);
    const counts = new Uint32Array(12 * 4 ** order);
    const extra = new Uint8Array(n);
    const run = (visit: (leg: number, first: number, last: number, part: number) => void) => {
      for (let l = 0; l < this.legs; l++) {
        const end = p.starts[l + 1] - 1;
        let first = p.starts[l];
        for (let i = first + 1; i <= end; i++) {
          if (i < end && part[i] === part[first]) continue;
          visit(l, first, i, part[first]);
          first = i;
        }
      }
    };
    for (let i = 0; i < n; i++) part[i] = cellOf(order, p.lat[i] / E7, p.lon[i] / E7);
    for (let l = 0; l < this.legs; l++) {
      for (let i = p.starts[l]; i < p.starts[l + 1] - 1; i++) {
        const m = Math.abs(p.lat[i + 1] - p.lat[i]) + Math.abs(p.lon[i + 1] - p.lon[i]) > 1e7 ? metresBetween(p.lat[i] / E7, p.lon[i] / E7, p.lat[i + 1] / E7, p.lon[i + 1] / E7) : 0;
        if (m > LONG) extra[i] = Math.min(200, Math.ceil(m / LONG) - 1);
      }
    }
    run((_, first, last, at) => {
      let k = last - first + 1;
      for (let i = first; i < last; i++) k += extra[i];
      counts[at] += k;
    });
    const firsts = new Uint32Array(counts.length + 1);
    for (let i = 0; i < counts.length; i++) firsts[i + 1] = firsts[i] + counts[i];
    const total = firsts[counts.length];
    const points = new ArrayBuffer(total * POINT_BYTES);
    const f32 = new Float32Array(points);
    const u32 = new Uint32Array(points);
    const centre = new Float64Array(counts.length * 3);
    const reach = new Float64Array(counts.length);
    const at: [number, number] = [0, 0];
    const v: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < counts.length; c++) {
      if (!counts[c]) continue;
      cellCentre(order, c, at);
      surface(at[0], at[1], v);
      centre.set(v, c * 3);
    }
    const next = firsts.slice();
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    run((leg, first, last, c) => {
      const cx = centre[c * 3];
      const cy = centre[c * 3 + 1];
      const cz = centre[c * 3 + 2];
      const put = (q: ArrayLike<number>, alt: number, gap: number, time: number, end: boolean) => {
        const o = next[c]++ * 6;
        const x = q[0] - cx;
        const y = q[1] - cy;
        const z = q[2] - cz;
        f32[o] = x;
        f32[o + 1] = y;
        f32[o + 2] = z;
        u32[o + 3] = (((alt + 32_768) & 65_535) << 16) | gap;
        u32[o + 4] = time;
        u32[o + 5] = end ? (leg | LAST) >>> 0 : leg;
        reach[c] = Math.max(reach[c], x * x + y * y + z * z);
      };
      for (let i = first; i <= last; i++) {
        surface(p.lat[i] / E7, p.lon[i] / E7, v);
        put(v, p.alt[i], i > first ? p.gap[i] : 0, p.time[i], i === last);
        if (i === last || !extra[i]) continue;
        // Points in between, along the great circle, on the ellipsoid; the gap is the whole piece's.
        unit(p.lat[i] / E7, p.lon[i] / E7, a);
        unit(p.lat[i + 1] / E7, p.lon[i + 1] / E7, b);
        const w = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
        const s = Math.sin(w) || 1;
        for (let j = 1; j <= extra[i]; j++) {
          const t = j / (extra[i] + 1);
          const ka = Math.sin((1 - t) * w) / s;
          const kb = Math.sin(t * w) / s;
          const x = a[0] * ka + b[0] * kb;
          const y = a[1] * ka + b[1] * kb;
          const z = a[2] * ka + b[2] * kb;
          surface(Math.atan2(z, Math.hypot(x, y)) / DEG, Math.atan2(y, x) / DEG, v);
          const A = p.alt[i];
          const B = p.alt[i + 1];
          put(v, A > GROUND && B > GROUND ? Math.round(A + (B - A) * t) : A, p.gap[i + 1], Math.round(p.time[i] + (p.time[i + 1] - p.time[i]) * t), false);
        }
      }
    });
    const groups: TrackGroup[] = [];
    for (let c = 0; c < counts.length; c++) if (counts[c]) groups.push({ first: firsts[c], count: counts[c], centre: [centre[c * 3], centre[c * 3 + 1], centre[c * 3 + 2]], reach: Math.sqrt(reach[c]) + 20_000 });
    return { level, tolerance: this.tolerance * LEVEL_STEP ** level, points, groups, count: total };
  }

  /**
   * The pieces under way in a span of time, for the replay: both ends in full
   * precision (a high and a low float), their heights, when, how long and leg. Sixteen
   * numbers a piece.
   */
  moving(from: number, to: number): { pieces: ArrayBuffer; count: number } {
    const t0 = Math.max(0, Math.round((from - this.base) * 10));
    const t1 = Math.round((to - this.base) * 10);
    const hit: number[] = [];
    for (let l = 0; l < this.legs; l++) {
      const s = this.starts[l];
      const e = this.starts[l + 1] - 1;
      if (this.time[e] < t0 || this.time[s] >= t1) continue;
      let lo = s;
      let hi = e;
      while (lo + 1 < hi) {
        const m = (lo + hi) >> 1;
        if (this.time[m] <= t0) lo = m;
        else hi = m;
      }
      for (let i = lo; i < e && this.time[i] < t1; i++) hit.push(i, l);
    }
    const n = hit.length / 2;
    const pieces = new ArrayBuffer(n * 64);
    const f = new Float32Array(pieces);
    const u = new Uint32Array(pieces);
    const v: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < n; k++) {
      const i = hit[k * 2];
      const o = k * 16;
      for (const [q, at] of [[i, 0], [i + 1, 6]] as const) {
        surface(this.lat[q] / E7, this.lon[q] / E7, v);
        for (let c = 0; c < 3; c++) {
          const hi = Math.fround(v[c]);
          f[o + at + c] = hi;
          f[o + at + 3 + c] = v[c] - hi;
        }
      }
      u[o + 12] = (((this.alt[i] + 32_768) & 65_535) << 16) | ((this.alt[i + 1] + 32_768) & 65_535);
      u[o + 13] = this.time[i];
      // How long it lasts, tenths of a second, and the longest silence in it, tens of seconds.
      u[o + 14] = ((Math.min(0xfffff, this.time[i + 1] - this.time[i]) << 12) | Math.min(4095, Math.ceil(this.gap[i + 1] / 10))) >>> 0;
      u[o + 15] = hit[k * 2 + 1];
    }
    return { pieces, count: n };
  }
}

const E2 = 1 - (WGS84.b * WGS84.b) / (WGS84.a * WGS84.a);
/** The place on the ellipsoid, earth-centred metres. */
function surface(lat: number, lon: number, out: [number, number, number]): void {
  const s = Math.sin(lat * DEG);
  const c = Math.cos(lat * DEG);
  const n = WGS84.a / Math.sqrt(1 - E2 * s * s);
  out[0] = n * c * Math.cos(lon * DEG);
  out[1] = n * c * Math.sin(lon * DEG);
  out[2] = n * (1 - E2) * s;
}
function unit(lat: number, lon: number, out: [number, number, number]): void {
  const c = Math.cos(lat * DEG);
  out[0] = c * Math.cos(lon * DEG);
  out[1] = c * Math.sin(lon * DEG);
  out[2] = Math.sin(lat * DEG);
}
