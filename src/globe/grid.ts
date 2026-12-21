/**
 * A traffic grid (or any raster along parallels and meridians) as a picture
 * at every distance: one pass over the file makes a smaller copy that stays
 * in memory, and everything finer than that is read from the file when the
 * view comes close enough to see it. A grid of ten gigabytes is shown from
 * space to a single harbour without being unpacked or converted.
 *
 * Values become densities - the cell's value per square kilometre - so a cell
 * in the north, which is narrower, is not taken for a quieter one, and every
 * coarser copy is the average of the finer: a colour means the same at every
 * distance.
 */

import { WGS84 } from './geodesy';
import type { Raster, RasterInfo } from './raster';

/** Texels along a side of a picture tile. */
export const TILE = 512;
/** Most cells the copy in memory may have (four bytes each, and a third more for its coarser ones). */
const BASE_CELLS = 40_000_000;
const DEG = Math.PI / 180;
/** Picture levels finer than the cells, so that they are rounded and not enlarged. */
const CLOSER = 2;
/** Between two cells the picture goes by this power of their values: evenly to the eye, on a scale of multiples. */
const SOFT = 0.2;
/** Weights of the four cells round a place `t` of the way from the second to the third (a cubic kernel that is never negative): round spots, no diamonds, nothing brighter than the cells are. */
function around(t: number, w: Float64Array): void {
  const near = (x: number) => (6 * x * x * x - 10 * x * x + 14 / 3) / 6;
  const far = (x: number) => ((-2 / 3) * x * x * x + 4 * x * x - 8 * x + 16 / 3) / 6;
  w[0] = far(1 + t);
  w[1] = near(t);
  w[2] = near(1 - t);
  w[3] = far(2 - t);
}

interface Copy {
  w: number;
  h: number;
  /** Source cells one cell of it covers, across and down. */
  step: number;
  data: Float32Array;
}

/** Square kilometres of a source cell in a row (geographic and Mercator grids alike). */
export function cellKm2(info: RasterInfo, y: number): number {
  const a = info.latAt(y) * DEG;
  const b = info.latAt(y + 1) * DEG;
  const e2 = 1 - (WGS84.b * WGS84.b) / (WGS84.a * WGS84.a);
  const m = (a + b) / 2;
  const s = 1 - e2 * Math.sin(m) ** 2;
  // Length of the parallel's piece times that of the meridian's.
  const across = ((WGS84.a * Math.cos(m)) / Math.sqrt(s)) * Math.abs(info.lonAt(1) - info.lonAt(0)) * DEG;
  const down = ((WGS84.a * (1 - e2)) / s ** 1.5) * Math.abs(a - b);
  return (across * down) / 1e6;
}

export interface GridInfo {
  /** Quantiles of the copy's filled cells (`densityGl.ts`). */
  ranks: Float32Array;
  /** The finest picture level worth asking for. */
  maxZoom: number;
  filled: number;
  /** The largest value; tiles hold shares of it. */
  top: number;
}

export class DensityGrid {
  private copies: Copy[] = [];
  private readonly step: number;
  private readonly win: Raster['window'];
  private readonly km2: Float64Array;
  /** The values are measured (a depth, a speed), not counted per cell: shown as they are, not per area. */
  measured = false;
  filled = 0;
  /** The largest density; tiles hold shares of it. */
  top = 0;

  constructor(
    readonly raster: Raster,
    cells = BASE_CELLS,
  ) {
    const { width, height } = raster.info;
    let step = 1;
    while (Math.ceil(width / step) * Math.ceil(height / step) > cells) step *= 2;
    this.step = step;
    this.win = raster.window?.bind(raster);
    this.copies = [{ w: Math.ceil(width / step), h: Math.ceil(height / step), step, data: new Float32Array(Math.ceil(width / step) * Math.ceil(height / step)) }];
    this.km2 = Float64Array.from({ length: height }, (_, y) => cellKm2(raster.info, y));
  }

  /** Takes rows of the file as they are read (`Raster.read`). */
  add(y: number, rows: number, data: ArrayLike<number>): void {
    const { width, nodata } = this.raster.info;
    const b = this.copies[0];
    const s = this.step;
    for (let j = 0; j < rows; j++) {
      const per = 1 / this.km2[y + j];
      const o = j * width;
      const t = Math.floor((y + j) / s) * b.w;
      for (let x = 0; x < width; x++) {
        const v = data[o + x];
        if (!(v > 0) || v === nodata || v > 1e37) continue;
        this.filled++;
        b.data[t + ((x / s) | 0)] += v * per;
      }
    }
  }

  /** After the last row: averages, and the coarser copies. */
  finish(): GridInfo {
    const { width, height } = this.raster.info;
    const b = this.copies[0];
    const s = this.step;
    if (s > 1) for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) b.data[y * b.w + x] /= Math.min(s, width - x * s) * Math.min(s, height - y * s);
    for (let from = b; from.w > 256 || from.h > 256; ) {
      const c: Copy = { w: Math.ceil(from.w / 2), h: Math.ceil(from.h / 2), step: from.step * 2, data: new Float32Array(Math.ceil(from.w / 2) * Math.ceil(from.h / 2)) };
      for (let y = 0; y < c.h; y++) {
        const y1 = Math.min(from.h - 1, y * 2 + 1);
        for (let x = 0; x < c.w; x++) {
          const x1 = Math.min(from.w - 1, x * 2 + 1);
          c.data[y * c.w + x] = (from.data[y * 2 * from.w + x * 2] + from.data[y * 2 * from.w + x1] + from.data[y1 * from.w + x * 2] + from.data[y1 * from.w + x1]) / 4;
        }
      }
      this.copies.push(c);
      from = c;
    }
    return this.look(false);
  }

  /** What a density is times to be shown: 1, or the cell's own size to have the measured value back. */
  private times(row: number): number {
    if (!this.measured) return 1;
    const at = Math.max(0, Math.min(this.km2.length - 1, row - 0.5));
    const i = Math.floor(at);
    return this.km2[i] + ((this.km2[i + 1] ?? this.km2[i]) - this.km2[i]) * (at - i);
  }

  /** The scale's figures, for values counted per cell or measured. */
  look(measured: boolean): GridInfo {
    this.measured = measured;
    const b = this.copies[0];
    let n = 0;
    for (const v of b.data) if (v > 0) n++;
    // A sample is enough for the ranks; every filled cell is looked at when there are few.
    const every = Math.max(1, Math.floor(n / 2_000_000));
    const some = new Float32Array(Math.ceil(n / every));
    let k = 0;
    let i = 0;
    this.top = 0;
    for (let y = 0; y < b.h; y++) {
      const m = this.times((y + 0.5) * b.step);
      for (let x = y * b.w; x < (y + 1) * b.w; x++) {
        const v = b.data[x] * m;
        if (v > this.top) this.top = v;
        if (v > 0 && i++ % every === 0) some[k++] = v;
      }
    }
    const sorted = some.subarray(0, k).sort();
    const ranks = Float32Array.from({ length: 1001 }, (_, q) => (k ? sorted[Math.round((q / 1000) * (k - 1))] : 0));
    const degrees = Math.abs(this.raster.info.lonAt(1) - this.raster.info.lonAt(0)) * (this.win ? 1 : this.step);
    return { ranks, maxZoom: Math.max(0, Math.min(16, Math.ceil(Math.log2(360 / (TILE * degrees)) + 0.4) + CLOSER)), filled: this.filled, top: this.top };
  }

  /**
   * The densities of one Web Mercator tile, row by row from the north, as
   * shares of `scaleTo`; null when there is nothing in it.
   */
  async tile(z: number, x: number, y: number, scaleTo = this.top): Promise<Float32Array | null> {
    const { info } = this.raster;
    const n = 2 ** z;
    const lon0 = (x / n) * 360 - 180;
    const dLon = 360 / n / TILE;
    const lonOf = info.lonAt(1) - info.lonAt(0);
    // Source cells a texel covers: which copy, or the file itself.
    const cells = dLon / Math.abs(lonOf);
    // Never one with cells smaller than a texel: a thin route would fall between the texels.
    const s0 = 2 ** Math.max(0, Math.ceil(Math.log2(cells * 0.98)));
    const fine = !!this.win && s0 < this.step;
    const copy = fine ? null : (this.copies.find((c) => c.step >= s0) ?? this.copies[this.copies.length - 1]);
    const s = fine ? s0 : copy!.step;
    // The row (in cells of size `s`, middles at whole numbers) of each texel's middle.
    const rows = new Float64Array(TILE);
    for (let j = 0; j < TILE; j++) rows[j] = rowOf(info, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + 0.5) / TILE)) / n))) * 180) / Math.PI) / s - 0.5;
    const cols = new Float64Array(TILE);
    const turn = 360 / Math.abs(lonOf);
    for (let i = 0; i < TILE; i++) {
      let c = (lon0 + (i + 0.5) * dLon - info.lonAt(0)) / lonOf;
      if (c < 0) c += turn;
      else if (c >= turn) c -= turn;
      cols[i] = c / s - 0.5;
    }
    const w = Math.ceil(info.width / s);
    const h = Math.ceil(info.height / s);
    const j0 = Math.max(0, Math.floor(Math.min(rows[0], rows[TILE - 1])) - 1);
    const j1 = Math.min(h - 1, Math.ceil(Math.max(rows[0], rows[TILE - 1])) + 2);
    let i0 = Infinity;
    let i1 = -1;
    for (const c of cols) {
      if (c < -1 || c > w) continue;
      i0 = Math.min(i0, Math.floor(c) - 1);
      i1 = Math.max(i1, Math.ceil(c) + 2);
    }
    if (j1 < j0 || i1 < 0) return null;
    i0 = Math.max(0, i0);
    i1 = Math.min(w - 1, i1);
    let data: Float32Array;
    let dw: number;
    let ox: number;
    let oy: number;
    if (fine) {
      data = await this.part(i0, j0, i1 - i0 + 1, j1 - j0 + 1, s);
      dw = i1 - i0 + 1;
      ox = i0;
      oy = j0;
    } else {
      data = copy!.data;
      dw = copy!.w;
      ox = oy = 0;
    }
    const out = new Float32Array(TILE * TILE);
    let any = false;
    if (cells / s < 0.7) {
      // Closer than the cells: rounded between them instead of a mosaic. Even ground stays exactly as it is.
      const x0 = i0;
      const span = i1 - i0 + 1;
      const roots = new Float32Array(span * (j1 - j0 + 1));
      for (let v = j0; v <= j1; v++) for (let u = i0; u <= i1; u++) roots[(v - j0) * span + u - i0] = Math.max(0, data[(v - oy) * dw + u - ox]) ** SOFT;
      const wx = new Float64Array(4);
      const wy = new Float64Array(4);
      const line = new Float64Array(span);
      for (let j = 0; j < TILE; j++) {
        const v = rows[j];
        if (v < -0.5 || v > h - 0.5) continue;
        const b = Math.floor(v);
        around(v - b, wy);
        line.fill(0);
        for (let m = 0; m < 4; m++) {
          const o = (Math.max(j0, Math.min(j1, b - 1 + m)) - j0) * span;
          for (let u = 0; u < span; u++) line[u] += roots[o + u] * wy[m];
        }
        const k = this.times((v + 0.5) * s) / (scaleTo || 1);
        for (let i = 0; i < TILE; i++) {
          const u = cols[i];
          if (u < -0.5 || u > w - 0.5) continue;
          const l = Math.floor(u);
          around(u - l, wx);
          let q = 0;
          for (let m = 0; m < 4; m++) q += line[Math.max(0, Math.min(span - 1, l - 1 + m - x0))] * wx[m];
          if (q > 1e-9) {
            out[j * TILE + i] = q ** (1 / SOFT) * k;
            any = true;
          }
        }
      }
      return any ? out : null;
    }
    for (let j = 0; j < TILE; j++) {
      const v = rows[j];
      if (v < -0.5 || v > h - 0.5) continue;
      const a = Math.max(0, Math.min(h - 1, Math.floor(v)));
      const b = Math.min(h - 1, a + 1);
      const f = Math.max(0, Math.min(1, v - a));
      const k = this.times((v + 0.5) * s) / (scaleTo || 1);
      const ra = (a - oy) * dw - ox;
      const rb = (b - oy) * dw - ox;
      for (let i = 0; i < TILE; i++) {
        const u = cols[i];
        if (u < -0.5 || u > w - 0.5) continue;
        const l = Math.max(0, Math.min(w - 1, Math.floor(u)));
        const r = Math.min(w - 1, l + 1);
        const g = Math.max(0, Math.min(1, u - l));
        const q = (data[ra + l] * (1 - g) + data[ra + r] * g) * (1 - f) + (data[rb + l] * (1 - g) + data[rb + r] * g) * f;
        if (q > 0) {
          out[j * TILE + i] = q * k;
          any = true;
        }
      }
    }
    return any ? out : null;
  }

  /** Densities from the file, `s` by `s` source cells averaged into one. */
  private async part(x: number, y: number, w: number, h: number, s: number): Promise<Float32Array> {
    const { info } = this.raster;
    const raw = await this.win!(x * s, y * s, w * s, h * s);
    const out = new Float32Array(w * h);
    for (let j = 0; j < h * s; j++) {
      if (y * s + j >= info.height) break;
      const per = 1 / this.km2[y * s + j] / (s * s);
      const o = Math.floor(j / s) * w;
      for (let i = 0; i < w * s; i++) {
        const v = raw[j * w * s + i];
        if (v > 0 && v !== info.nodata && v < 1e37) out[o + ((i / s) | 0)] += v * per;
      }
    }
    return out;
  }
}

/** The row (edges at whole numbers) a parallel runs through. */
function rowOf(info: RasterInfo, lat: number): number {
  const a = info.latAt(0);
  const b = info.latAt(info.height);
  if (info.geographic) return ((lat - a) / (b - a)) * info.height;
  const m = (v: number) => Math.asinh(Math.tan(v * DEG));
  return ((m(lat) - m(a)) / (m(b) - m(a))) * info.height;
}

/** A float as a half: what the graphics card filters everywhere. */
const F = new Float32Array(1);
const U = new Uint32Array(F.buffer);
export function toHalf(v: number): number {
  F[0] = v;
  const x = U[0];
  const e = ((x >>> 23) & 255) - 112;
  if (e >= 31) return 0x7bff;
  if (e <= 0) return e < -10 ? 0 : (((x & 0x7fffff) | 0x800000) >> (14 - e)) & 0x3ff;
  return (e << 10) | ((x >>> 13) & 0x3ff);
}

/** A tile's shares as halves, times 1024: down to a sixteen-billionth of the largest. */
export function packTile(t: Float32Array): Uint16Array {
  const out = new Uint16Array(t.length);
  for (let i = 0; i < t.length; i++) if (t[i] > 0) out[i] = Math.max(1, toHalf(t[i] * TILE_SCALE));
  return out;
}
export const TILE_SCALE = 1024;
