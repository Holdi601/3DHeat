import { describe, expect, it } from 'vitest';
import { cellCentre } from './cells';
import { fromMollweide, lzw, openAscii, openTiff, RasterError } from './raster';
import { rasterPlaces } from './rasterPlaces';

/** A small TIFF writer for the test: one strip per `rowsPerStrip` rows, or tiles. */
function tiff(o: { w: number; h: number; data: number[]; bits: 8 | 16 | 32; float?: boolean; signed?: boolean; compression?: number; predictor?: number; pack?: (b: Uint8Array) => Uint8Array; tile?: number; origin: [number, number]; pixel: number; epsg?: number; projected?: number; nodata?: string }): Uint8Array {
  const bytes = o.bits / 8;
  const cell = (dv: DataView, at: number, v: number) => (o.float ? dv.setFloat32(at, v, true) : o.bits === 8 ? dv.setUint8(at, v & 255) : o.bits === 16 ? dv.setUint16(at, v & 65535, true) : dv.setUint32(at, v >>> 0, true));
  const blocks: Uint8Array[] = [];
  const bw = o.tile ?? o.w;
  const bh = o.tile ?? 2;
  for (let y = 0; y < o.h; y += bh)
    for (let x = 0; x < o.w; x += bw) {
      const rows = o.tile ? bh : Math.min(bh, o.h - y);
      const b = new Uint8Array(bw * rows * bytes);
      const dv = new DataView(b.buffer);
      for (let j = 0; j < rows; j++) {
        let prev = 0;
        for (let i = 0; i < bw; i++) {
          const v = y + j < o.h && x + i < o.w ? o.data[(y + j) * o.w + x + i] : 0;
          cell(dv, (j * bw + i) * bytes, o.predictor === 2 ? v - prev : v);
          prev = v;
        }
      }
      blocks.push(o.pack ? o.pack(b) : b);
    }
  const tags: Array<[number, number, number[]]> = [
    [256, 3, [o.w]],
    [257, 3, [o.h]],
    [258, 3, [o.bits]],
    [259, 3, [o.compression ?? 1]],
    [277, 3, [1]],
    [317, 3, [o.predictor ?? 1]],
    [339, 3, [o.float ? 3 : o.signed ? 2 : 1]],
    [33550, 12, [o.pixel, o.pixel, 0]],
    [33922, 12, [0, 0, 0, o.origin[0], o.origin[1], 0]],
    [34735, 3, o.projected ? [1, 1, 0, 2, 1024, 0, 1, 1, 3072, 0, 1, o.projected] : [1, 1, 0, 2, 1024, 0, 1, 2, 2048, 0, 1, o.epsg ?? 4326]],
  ];
  if (o.nodata) tags.push([42113, 2, [...`${o.nodata}\0`].map((c) => c.charCodeAt(0))]);
  const head = 8 + 2 + (tags.length + 2) * 12 + 4;
  const size: Record<number, number> = { 2: 1, 3: 2, 4: 4, 12: 8 };
  let at = head + 400;
  const offsets = blocks.map((b) => {
    const p = at;
    at += b.length;
    return p;
  });
  if (o.tile) tags.push([322, 3, [bw]], [323, 3, [bh]], [324, 4, offsets], [325, 4, blocks.map((b) => b.length)]);
  else tags.push([273, 4, offsets], [278, 3, [bh]], [279, 4, blocks.map((b) => b.length)]);
  tags.sort((a, b) => a[0] - b[0]);
  const out = new Uint8Array(at);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0x4949, true);
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, tags.length, true);
  let far = 8 + 2 + tags.length * 12 + 4;
  tags.forEach(([id, type, v], i) => {
    const e = 10 + i * 12;
    dv.setUint16(e, id, true);
    dv.setUint16(e + 2, type, true);
    dv.setUint32(e + 4, v.length, true);
    let p = e + 8;
    if (v.length * size[type] > 4) {
      dv.setUint32(e + 8, far, true);
      p = far;
      far += v.length * size[type];
    }
    v.forEach((x, k) => (type === 12 ? dv.setFloat64(p + k * 8, x, true) : type === 4 ? dv.setUint32(p + k * 4, x, true) : type === 3 ? dv.setUint16(p + k * 2, x, true) : dv.setUint8(p + k, x)));
  });
  if (far > offsets[0]) throw new Error('test TIFF: tags run into the data');
  blocks.forEach((b, i) => out.set(b, offsets[i]));
  return out;
}

const read = (b: Uint8Array) => (at: number, n: number) => Promise.resolve(b.slice(at, Math.min(b.length, at + n)).buffer as ArrayBuffer);

async function all(b: Uint8Array): Promise<{ data: number[]; at: Array<[number, number]>; r: Awaited<ReturnType<typeof openTiff>> }> {
  const r = await openTiff(read(b));
  const data: number[] = [];
  await r.read((_, rows, d) => void data.push(...Array.from(d).slice(0, rows * r.info.width)));
  const at: Array<[number, number]> = [];
  for (let y = 0; y < r.info.height; y++) for (let x = 0; x < r.info.width; x++) at.push([...r.info.place(x, y, [0, 0])] as [number, number]);
  return { data, at, r };
}

const DATA = [0, 5, 9, 1, 2, 3, 250, 8, 7, 0, 0, 77, 6, 4, 12];

/** LZW as TIFF has it, written the plain way round: the reader is checked against it. */
function packLzw(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let have = 0;
  const put = (code: number, bits: number) => {
    acc = acc * 2 ** bits + code;
    have += bits;
    while (have >= 8) {
      const top = Math.floor(acc / 2 ** (have - 8));
      out.push(top);
      acc -= top * 2 ** (have - 8);
      have -= 8;
    }
  };
  let table = new Map<string, number>();
  let next = 258;
  let bits = 9;
  put(256, 9);
  let w = '';
  const codeOf = (s: string) => (s.length === 1 ? s.charCodeAt(0) : table.get(s)!);
  for (const b of src) {
    const c = String.fromCharCode(b);
    if (!w || table.has(w + c)) {
      w += c;
      continue;
    }
    put(codeOf(w), bits);
    table.set(w + c, next++);
    if (next >= 1 << bits && bits < 12) bits++;
    if (next >= 4094) {
      put(256, bits);
      table = new Map();
      next = 258;
      bits = 9;
    }
    w = c;
  }
  if (w) put(codeOf(w), bits);
  put(257, next + 1 >= 1 << bits && bits < 12 ? bits + 1 : bits);
  if (have) put(0, 8 - have);
  return Uint8Array.from(out);
}

describe('GeoTIFF', () => {
  it('reads strips of whole numbers and floats with their places', async () => {
    const a = await all(tiff({ w: 5, h: 3, data: DATA, bits: 16, origin: [10, 50], pixel: 0.5 }));
    expect(a.data).toEqual(DATA);
    expect(a.at[0]).toEqual([49.75, 10.25]);
    expect(a.at[14]).toEqual([48.75, 12.25]);
    const f = await all(tiff({ w: 5, h: 3, data: DATA.map((x) => x + 0.5), bits: 32, float: true, origin: [10, 50], pixel: 0.5 }));
    expect(f.data).toEqual(DATA.map((x) => x + 0.5));
  });

  it('reads tiles, with the differences taken back', async () => {
    const data = Array.from({ length: 40 * 20 }, (_, i) => (i * 37) % 250);
    for (const predictor of [1, 2]) expect((await all(tiff({ w: 40, h: 20, data, bits: 16, tile: 16, predictor, origin: [0, 0], pixel: 1 }))).data).toEqual(data);
  });

  it('unpacks LZW, also past every change of code length', async () => {
    let s = 7;
    const noise = Uint8Array.from({ length: 30_000 }, (_, i) => (i % 5 ? (s = (s * 1103515245 + 12345) & 0x7fffffff) >> 20 : 9) & 63);
    expect(lzw(packLzw(noise), noise.length)).toEqual(noise);
    expect((await all(tiff({ w: 5, h: 3, data: DATA, bits: 8, compression: 5, pack: packLzw, origin: [0, 0], pixel: 1 }))).data).toEqual(DATA);
  });

  it('knows the empty value, web Mercator, and says why not', async () => {
    const n = await all(tiff({ w: 5, h: 3, data: DATA, bits: 16, nodata: '77', origin: [0, 0], pixel: 1 }));
    expect(n.r.info.nodata).toBe(77);
    const m = await all(tiff({ w: 5, h: 3, data: DATA, bits: 16, projected: 3857, origin: [0, 6_446_275.84], pixel: 1000 }));
    expect(m.at[0][0]).toBeCloseTo(50, 2);
    expect(m.at[0][1]).toBeCloseTo(500 / 111_319.49, 6);
    await expect(all(tiff({ w: 5, h: 3, data: DATA, bits: 16, projected: 2163, origin: [0, 0], pixel: 1000 }))).rejects.toThrow(RasterError);
    await expect(openTiff(read(new Uint8Array(200)))).rejects.toThrow(RasterError);
  });

  it('turns Mollweide back into places', () => {
    const c = fromMollweide(0, 0, [9, 9]);
    expect(c[0]).toBeCloseTo(0, 9);
    expect(c[1]).toBeCloseTo(0, 9);
    // The published edge of the world: twice the square root of two radii.
    expect(Math.abs(fromMollweide(2 * Math.SQRT2 * 6_378_137, 0, [0, 0])[1])).toBeCloseTo(180, 6);
    expect(fromMollweide(0, Math.SQRT2 * 6_378_137, [0, 0])[0]).toBeCloseTo(90, 4);
    expect(fromMollweide(17_000_000, 6_000_000, [0, 0])[1]).toBeNaN();
  });
});

describe('ASCII grid', () => {
  it('reads the header either way and the rows from the north', async () => {
    const r = await openAscii(new Blob(['ncols 3\nnrows 2\nxllcorner 10\nyllcorner 40\ncellsize 1\nNODATA_value -9999\n1 2 -9999\n4 5 6\n']));
    const d: number[] = [];
    await r.read((_, rows, a) => void d.push(...Array.from(a).slice(0, rows * 3)));
    expect(d).toEqual([1, 2, -9999, 4, 5, 6]);
    expect(r.info.place(0, 0, [0, 0])).toEqual([41.5, 10.5]);
    expect(r.info.nodata).toBe(-9999);
  });
});

describe('a raster as rows', () => {
  const w = 60;
  const h = 40;
  const data = Array.from({ length: w * h }, (_, i) => (i % 7 ? i % 11 : 0));
  const sum = data.reduce((a, b) => a + b, 0);
  const make = () => openTiff(read(tiff({ w, h, data, bits: 16, origin: [5, 50], pixel: 0.05 })));
  it('keeps the cells of a small one', async () => {
    const { places, filled } = await rasterPlaces(await make(), 'a.tif', 'value', null);
    expect(places.count).toBe(filled);
    expect(places.columns[0].data.reduce((a, b) => a + b, 0)).toBe(sum);
  });
  it('adds up a large one into the grid without losing anything, however coarse it must go', async () => {
    for (const maxRows of [1e9, 60]) {
      const { places, filled } = await rasterPlaces(await make(), 'a.tif', 'value', null, { keep: 100, maxRows });
      expect(places.count).toBeLessThanOrEqual(maxRows);
      expect(places.columns[0].data.reduce((a, b) => a + b, 0)).toBe(sum);
      expect(places.sourceCells).toBe(filled);
      const [la, lo] = cellCentre(places.order!, 0);
      expect(Number.isFinite(la + lo)).toBe(true);
    }
  });
});
