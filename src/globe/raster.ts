/**
 * Reads rasters with a place on the earth, however large, a strip of rows at
 * a time: GeoTIFF (also BigTIFF; plain, LZW, Deflate or PackBits; whole and
 * floating numbers) and ESRI ASCII grids. Latitude/longitude, Web Mercator,
 * World Mollweide and UTM grids are placed exactly.
 */

import { fromUtm } from '../world/mgrs';
import { WGS84 } from './geodesy';

export interface RasterInfo {
  width: number;
  height: number;
  /** Size of a cell on the ground near the equator or the middle, metres. */
  cellMetres: number;
  /** Degrees when the grid's rows are parallels and its columns meridians. */
  geographic: boolean;
  nodata: number;
  /** Middle of a cell, degrees. */
  place(x: number, y: number, out: [number, number]): [number, number];
  /** Edges, for a geographic or Mercator grid: the longitude of a column's left edge, the latitude of a row's top edge. */
  lonAt(x: number): number;
  latAt(y: number): number;
  /** Rows and columns run along parallels and meridians (geographic, Web Mercator). */
  aligned: boolean;
}

export type RowSink = (y: number, rows: number, data: ArrayLike<number>) => void | Promise<void>;

export interface Raster {
  info: RasterInfo;
  /** Hands every row over, top to bottom, `rows` at a time (`data` is reused: read it before returning). */
  read(sink: RowSink): Promise<void>;
  /** A part of it, read from the file alone; missing where the file can only be read through. Cells outside are 0. */
  window?(x: number, y: number, w: number, h: number): Promise<Float32Array>;
}

export class RasterError extends Error {
  constructor(readonly why: 'format' | 'compression' | 'projection' | 'place') {
    super(why);
  }
}

type Bytes = (at: number, n: number) => Promise<ArrayBuffer>;

export const bytesOf =
  (b: Blob): Bytes =>
  (at, n) =>
    b.slice(at, at + n).arrayBuffer();

const SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

/** TIFF's LZW (most significant bit first, early change). */
export function lzw(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  // Each code: where its text lies in the output, and how long it is.
  const at = new Uint32Array(4097);
  const len = new Uint16Array(4097);
  let n = 0;
  let next = 258;
  let bits = 9;
  let acc = 0;
  let have = 0;
  let prev = -1;
  let p = 0;
  while (n < size) {
    while (have < bits) {
      if (p >= src.length) return out;
      acc = ((acc << 8) | src[p++]) & 0xffffff;
      have += 8;
    }
    const code = (acc >>> (have - bits)) & ((1 << bits) - 1);
    have -= bits;
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      bits = 9;
      prev = -1;
      continue;
    }
    const start = n;
    if (code < 256) out[n++] = code;
    else if (code < next) {
      const a = at[code];
      const l = len[code];
      for (let i = 0; i < l && n < size; i++) out[n++] = out[a + i];
    } else {
      // The text being made right now: the last one and its first letter.
      const l = prev < 256 ? 1 : len[prev];
      const a = start - l;
      for (let i = 0; i < l && n < size; i++) out[n++] = out[a + i];
      if (n < size) out[n++] = out[a];
    }
    if (prev >= 0 && next < 4097) {
      // The last text and this one's first letter lie next to each other in the output already.
      const l = prev < 256 ? 1 : len[prev];
      at[next] = start - l;
      len[next] = l + 1;
      next++;
    }
    prev = code;
    if (next >= (1 << bits) - 1 && bits < 12) bits++;
  }
  return out;
}

function packbits(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let n = 0;
  for (let p = 0; p < src.length && n < size; ) {
    const c = (src[p++] << 24) >> 24;
    if (c >= 0) {
      out.set(src.subarray(p, p + Math.min(c + 1, size - n)), n);
      p += c + 1;
      n += c + 1;
    } else if (c !== -128) {
      out.fill(src[p++], n, Math.min(size, n + 1 - c));
      n += 1 - c;
    }
  }
  return out;
}

async function inflate(src: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([src as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** World Mollweide's inverse on the ball of the ellipsoid's equator (EPSG/ESRI:54009). */
export function fromMollweide(x: number, y: number, out: [number, number]): [number, number] {
  const R = WGS84.a;
  const th = Math.asin(Math.max(-1, Math.min(1, y / (R * Math.SQRT2))));
  const c = Math.cos(th);
  out[0] = (Math.asin(Math.max(-1, Math.min(1, (2 * th + Math.sin(2 * th)) / Math.PI))) * 180) / Math.PI;
  out[1] = c < 1e-9 ? 0 : ((x * Math.PI) / (2 * R * Math.SQRT2 * c)) * (180 / Math.PI);
  if (Math.abs(out[1]) > 180.0001) out[1] = NaN;
  return out;
}

export async function openTiff(read: Bytes): Promise<Raster> {
  const head = new DataView(await read(0, 16));
  const le = head.getUint16(0, true) === 0x4949;
  if (!le && head.getUint16(0, false) !== 0x4d4d) throw new RasterError('format');
  const magic = head.getUint16(2, le);
  if (magic !== 42 && magic !== 43) throw new RasterError('format');
  const big = magic === 43;
  const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, le));
  const ifd = big ? u64(head, 8) : head.getUint32(4, le);
  const nv = new DataView(await read(ifd, big ? 8 : 2));
  const count = big ? u64(nv, 0) : nv.getUint16(0, le);
  const step = big ? 20 : 12;
  const dir = new DataView(await read(ifd + (big ? 8 : 2), count * step));
  const tags = new Map<number, { type: number; n: number; at: number; inline: number }>();
  for (let i = 0; i < count; i++) {
    const o = i * step;
    const type = dir.getUint16(o + 2, le);
    const n = big ? u64(dir, o + 4) : dir.getUint32(o + 4, le);
    const small = (SIZE[type] ?? 1) * n <= (big ? 8 : 4);
    const v = o + (big ? 12 : 8);
    tags.set(dir.getUint16(o, le), { type, n, at: small ? -1 : big ? u64(dir, v) : dir.getUint32(v, le), inline: v });
  }
  const values = async (tag: number): Promise<Float64Array | null> => {
    const t = tags.get(tag);
    if (!t) return null;
    const size = SIZE[t.type] ?? 1;
    const v = t.at < 0 ? dir : new DataView(await read(t.at, size * t.n));
    const base = t.at < 0 ? t.inline : 0;
    const out = new Float64Array(t.n);
    for (let i = 0; i < t.n; i++) {
      const o = base + i * size;
      out[i] =
        t.type === 3 ? v.getUint16(o, le)
        : t.type === 4 || t.type === 13 ? v.getUint32(o, le)
        : t.type === 16 || t.type === 18 ? u64(v, o)
        : t.type === 12 ? v.getFloat64(o, le)
        : t.type === 11 ? v.getFloat32(o, le)
        : t.type === 9 ? v.getInt32(o, le)
        : t.type === 8 ? v.getInt16(o, le)
        : v.getUint8(o);
    }
    return out;
  };
  const one = async (tag: number, or: number) => (await values(tag))?.[0] ?? or;
  const text = async (tag: number) => {
    const b = await values(tag);
    return b ? String.fromCharCode(...b).replace(/\0.*$/s, '') : '';
  };
  const width = await one(256, 0);
  const height = await one(257, 0);
  const bits = await one(258, 1);
  const comp = await one(259, 1);
  const spp = await one(277, 1);
  const planar = await one(284, 1);
  const predictor = await one(317, 1);
  const format = await one(339, 1);
  if (!width || !height) throw new RasterError('format');
  if (![1, 5, 8, 32946, 32773].includes(comp)) throw new RasterError('compression');
  if (![8, 16, 32, 64].includes(bits)) throw new RasterError('format');
  const tiled = tags.has(322);
  const tw = tiled ? await one(322, 0) : width;
  const th = tiled ? await one(323, 0) : Math.min(height, await one(278, height));
  const offsets = (await values(tiled ? 324 : 273))!;
  const sizes = (await values(tiled ? 325 : 279))!;
  const across = Math.ceil(width / tw);
  const inPixel = planar === 1 ? spp : 1;
  const bytes = bits / 8;

  // ---- where it lies
  const scale = await values(33550);
  const tie = await values(33922);
  const matrix = await values(34264);
  let ox: number;
  let oy: number;
  let dx: number;
  let dy: number;
  if (scale && tie) {
    dx = scale[0];
    dy = -scale[1];
    ox = tie[3] - tie[0] * dx;
    oy = tie[4] - tie[1] * dy;
  } else if (matrix && matrix[1] === 0 && matrix[4] === 0) {
    [dx, dy, ox, oy] = [matrix[0], matrix[5], matrix[3], matrix[7]];
  } else throw new RasterError('place');
  const geo = new Map<number, number>();
  const keys = await values(34735);
  if (keys) for (let i = 4; i + 3 < keys.length; i += 4) if (keys[i + 1] === 0) geo.set(keys[i], keys[i + 3]);
  if (geo.get(1025) === 2) {
    // The place given is a cell's middle, not its corner.
    ox -= dx / 2;
    oy -= dy / 2;
  }
  const names = await text(34737);
  const epsg = geo.get(3072) ?? 0;
  const model = geo.get(1024) ?? (Math.abs(ox) <= 361 && Math.abs(oy) <= 91 ? 2 : 0);
  const kind = model === 2 ? 'degrees' : epsg === 3857 || epsg === 900913 ? 'mercator' : epsg === 54009 || /mollweide/i.test(names) ? 'mollweide' : epsg >= 32601 && epsg <= 32760 ? 'utm' : null;
  if (!kind) throw new RasterError('projection');
  const nodata = tags.has(42113) ? Number(await text(42113)) : NaN;
  const info = placed(width, height, kind, ox, oy, dx, dy, epsg, nodata);

  const block = async (i: number, rows: number): Promise<ArrayLike<number> | null> => (sizes[i] ? unpack(new Uint8Array(await read(offsets[i], sizes[i])), rows) : null);
  /** Blocks `from` to `to`, in one reading where they lie one after the other in the file. */
  const blocks = async (from: number, to: number, rows: number): Promise<Array<ArrayLike<number> | null>> => {
    const out: Array<ArrayLike<number> | null> = [];
    for (let i = from; i < to; ) {
      let j = i;
      let at = offsets[i];
      while (j < to && sizes[j] && offsets[j] === at && at - offsets[i] < 64e6) at += sizes[j++];
      if (j === i) {
        out.push(await block(i, rows));
        i++;
        continue;
      }
      const all = new Uint8Array(await read(offsets[i], at - offsets[i]));
      const first = offsets[i];
      out.push(...(await Promise.all(Array.from({ length: j - i }, (_, k) => unpack(all.subarray(offsets[i + k] - first, offsets[i + k] - first + sizes[i + k]), rows)))));
      i = j;
    }
    return out;
  };
  const unpack = async (raw: Uint8Array, rows: number): Promise<ArrayLike<number>> => {
    const need = tw * rows * inPixel * bytes;
    const b = comp === 1 ? raw : comp === 5 ? lzw(raw, need) : comp === 32773 ? packbits(raw, need) : await inflate(raw);
    if (!le && bytes > 1 && predictor !== 3) for (let k = 0; k + bytes <= b.length; k += bytes) b.subarray(k, k + bytes).reverse();
    const line = tw * inPixel;
    if (predictor === 3) {
      // Floating point: differences between bytes, the high bytes of the row first.
      const lb = line * bytes;
      const t = new Uint8Array(lb);
      for (let r = 0; r < rows; r++) {
        const row = b.subarray(r * lb, r * lb + lb);
        for (let k = inPixel; k < lb; k++) row[k] = (row[k] + row[k - inPixel]) & 255;
        for (let k = 0; k < line; k++) for (let q = 0; q < bytes; q++) t[k * bytes + (bytes - 1 - q)] = row[q * line + k];
        row.set(t);
      }
    }
    const buf = b.byteOffset % bytes === 0 ? b.buffer : b.slice().buffer;
    const start = b.byteOffset % bytes === 0 ? b.byteOffset : 0;
    const n = Math.floor(b.length / bytes);
    const a =
      format === 3 ? (bits === 64 ? new Float64Array(buf, start, n) : new Float32Array(buf, start, n))
      : format === 2 ? (bits === 8 ? new Int8Array(buf, start, n) : bits === 16 ? new Int16Array(buf, start, n) : new Int32Array(buf, start, n))
      : bits === 8 ? new Uint8Array(buf, start, n) : bits === 16 ? new Uint16Array(buf, start, n) : new Uint32Array(buf, start, n);
    if (predictor === 2) for (let r = 0; r < rows; r++) for (let k = inPixel; k < line; k++) a[r * line + k] += a[r * line + k - inPixel];
    return a;
  };
  // Blocks read last, for windows: neighbouring ones ask for the same.
  const kept = new Map<number, Promise<ArrayLike<number> | null>>();
  const keep = Math.max(8, Math.floor(96e6 / (tw * th * inPixel * bytes)));
  const near = (i: number, rows: number) => {
    let b = kept.get(i);
    if (b) kept.delete(i);
    else b = block(i, rows);
    kept.set(i, b);
    if (kept.size > keep) kept.delete(kept.keys().next().value!);
    return b;
  };
  return {
    info,
    async window(x, y, w, h) {
      const out = new Float32Array(w * h);
      const jobs: Array<Promise<void>> = [];
      for (let j = Math.max(0, Math.floor(y / th)); j * th < Math.min(height, y + h); j++) {
        for (let i = Math.max(0, Math.floor(x / tw)); i * tw < Math.min(width, x + w); i++) {
          jobs.push(
            near(j * across + i, tiled ? th : Math.min(th, height - j * th)).then((a) => {
              if (!a) return;
              const x0 = Math.max(x, i * tw);
              const x1 = Math.min(x + w, width, (i + 1) * tw);
              const y1 = Math.min(y + h, height, (j + 1) * th);
              for (let r = Math.max(y, j * th); r < y1; r++) for (let c = x0; c < x1; c++) out[(r - y) * w + c - x] = a[((r - j * th) * tw + c - i * tw) * inPixel];
            }),
          );
        }
      }
      await Promise.all(jobs);
      return out;
    },
    async read(sink) {
      const strip = new Float64Array(width * th);
      const down = Math.ceil(height / th);
      for (let j = 0; j < down; j++) {
        const rows = Math.min(th, height - j * th);
        const parts = await blocks(j * across, (j + 1) * across, tiled ? th : rows);
        parts.forEach((a, i) => {
          const x0 = i * tw;
          const w = Math.min(tw, width - x0);
          for (let r = 0; r < rows; r++) {
            const o = r * width + x0;
            if (!a) strip.fill(nodata === nodata ? nodata : 0, o, o + w);
            else if (inPixel === 1) for (let k = 0, s = r * tw; k < w; k++) strip[o + k] = a[s + k];
            else for (let k = 0, s = r * tw * inPixel; k < w; k++) strip[o + k] = a[s + k * inPixel];
          }
        });
        await sink(j * th, rows, strip.length === rows * width ? strip : strip.subarray(0, rows * width));
      }
    },
  };
}

function placed(width: number, height: number, kind: 'degrees' | 'mercator' | 'mollweide' | 'utm', ox: number, oy: number, dx: number, dy: number, epsg: number, nodata: number): RasterInfo {
  const deg = 180 / Math.PI;
  const wrap = (lon: number) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
  const place: RasterInfo['place'] =
    kind === 'degrees'
      ? (x, y, out) => {
          out[0] = oy + (y + 0.5) * dy;
          out[1] = wrap(ox + (x + 0.5) * dx);
          return out;
        }
      : kind === 'mercator'
        ? (x, y, out) => {
            out[0] = Math.atan(Math.sinh((oy + (y + 0.5) * dy) / WGS84.a)) * deg;
            out[1] = wrap(((ox + (x + 0.5) * dx) / WGS84.a) * deg);
            return out;
          }
        : kind === 'mollweide'
          ? (x, y, out) => fromMollweide(ox + (x + 0.5) * dx, oy + (y + 0.5) * dy, out)
          : (x, y, out) => {
              const [la, lo] = fromUtm({ zone: epsg % 100, south: epsg > 32700, easting: ox + (x + 0.5) * dx, northing: oy + (y + 0.5) * dy });
              out[0] = la;
              out[1] = lo;
              return out;
            };
  return {
    width,
    height,
    cellMetres: kind === 'degrees' ? Math.abs(dy) * 111_195 : Math.abs(dy),
    geographic: kind === 'degrees',
    nodata,
    place,
    aligned: kind === 'degrees' || kind === 'mercator',
    lonAt: (x) => (kind === 'degrees' ? ox + x * dx : ((ox + x * dx) / WGS84.a) * deg),
    latAt: (y) => (kind === 'degrees' ? oy + y * dy : Math.atan(Math.sinh((oy + y * dy) / WGS84.a)) * deg),
  };
}

/** An ESRI ASCII grid in degrees: `ncols`, `nrows`, a corner, `cellsize`, then the rows. */
export async function openAscii(blob: Blob): Promise<Raster> {
  const head = await blob.slice(0, 4096).text();
  const val = (k: string) => {
    const m = new RegExp(`^\\s*${k}\\s+(\\S+)`, 'im').exec(head);
    return m ? Number(m[1]) : NaN;
  };
  const width = val('ncols');
  const height = val('nrows');
  const size = val('cellsize');
  let west = val('xllcorner');
  let south = val('yllcorner');
  if (!Number.isFinite(west)) west = val('xllcenter') - size / 2;
  if (!Number.isFinite(south)) south = val('yllcenter') - size / 2;
  if (!(width > 0) || !(height > 0) || !(size > 0)) throw new RasterError('format');
  if (![west, south].every(Number.isFinite) || Math.abs(west) > 361 || Math.abs(south) > 91) throw new RasterError('projection');
  const nodata = val('nodata_value');
  const info = placed(width, height, 'degrees', west, south + height * size, size, -size, 0, nodata);
  return {
    info,
    async read(sink) {
      const row = new Float64Array(width);
      let y = 0;
      let k = 0;
      let inHead = true;
      let rest = '';
      const r = blob.stream().pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
      for (;;) {
        const { done, value } = await r.read();
        let text = rest + (value ?? '');
        if (!done) {
          const cut = Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), text.lastIndexOf('\t'));
          rest = text.slice(cut + 1);
          text = text.slice(0, cut + 1);
        } else rest = '';
        if (inHead) {
          // The head's lines start with a letter; the rows with a number.
          const m = /(^|\n)\s*[-+.\d]/.exec(text);
          if (!m) {
            if (done) break;
            rest = text + rest;
            continue;
          }
          text = text.slice(m.index);
          inHead = false;
        }
        for (const s of text.split(/\s+/)) {
          if (!s || y >= height) continue;
          row[k++] = Number(s);
          if (k === width) {
            await sink(y++, 1, row);
            k = 0;
          }
        }
        if (done) break;
      }
    },
  };
}

/** Whether a file is a raster this reads, by its name. */
export const isRaster = (name: string) => /\.(tiff?|gtiff|asc|agr|grd)$/i.test(name);

export async function openRaster(file: Blob, name: string): Promise<Raster> {
  return /\.tiff?$|\.gtiff$/i.test(name) ? openTiff(bytesOf(file)) : openAscii(file);
}
