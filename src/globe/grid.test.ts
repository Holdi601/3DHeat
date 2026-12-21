import { describe, expect, it } from 'vitest';
import { cellKm2, DensityGrid, packTile, TILE, TILE_SCALE, toHalf } from './grid';
import { openAscii, type Raster } from './raster';
import { rasterPlaces } from './rasterPlaces';

/** A made-up grid of `w` by `h` cells over the whole earth. */
async function world(w: number, h: number, v: (x: number, y: number) => number): Promise<Raster> {
  const rows = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_x, x) => v(x, y)).join(' '));
  const r = await openAscii(new Blob([`ncols ${w}\nnrows ${h}\nxllcorner -180\nyllcorner -90\ncellsize ${360 / w}\nNODATA_value -9\n${rows.join('\n')}\n`]));
  const all = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_x, x) => v(x, y)));
  r.window = async (x, y, ww, hh) => Float32Array.from({ length: ww * hh }, (_, i) => all[y + Math.floor(i / ww)]?.[x + (i % ww)] ?? 0);
  return r;
}

async function filled(r: Raster, cells?: number) {
  const g = new DensityGrid(r, cells);
  await r.read((y, rows, data) => g.add(y, rows, data));
  return { g, info: g.finish() };
}

/** Kilometres squared under a texel of a Web Mercator tile. */
const texelKm2 = (z: number, y: number, j: number) => {
  const n = 2 ** z;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + 0.5) / TILE)) / n)));
  return ((40075.017 * Math.cos(lat)) / n / TILE) ** 2;
};

describe('density grids', () => {
  it('knows the area of a cell', () => {
    // The whole earth in cells of a degree: 510 million square kilometres.
    let sum = 0;
    const info = { lonAt: (x: number) => x - 180, latAt: (y: number) => 90 - y } as Raster['info'];
    for (let y = 0; y < 180; y++) sum += cellKm2(info, y) * 360;
    expect(sum / 510_065_622).toBeCloseTo(1, 3);
  });

  it('shows the same density at every zoom, in memory or from the file', async () => {
    // As much per square kilometre everywhere between 60 south and 60 north.
    const info = { lonAt: (x: number) => x - 180, latAt: (y: number) => 90 - y } as Raster['info'];
    const r = await world(360, 180, (_, y) => (y >= 30 && y < 150 ? cellKm2(info, y) * 7 : 0));
    for (const cells of [40_000_000, 5000]) {
      const { g, info: i } = await filled(r, cells);
      expect(i.ranks[500]).toBeCloseTo(7, 3);
      for (const [z, x, y] of [[0, 0, 0], [1, 1, 0], [3, 4, 3], [4, 3, 8]] as const) {
        const t = (await g.tile(z, x, y, 1))!;
        const j = z === 0 ? 200 : 340;
        expect(t[j * TILE + 200], `${cells} ${z}`).toBeCloseTo(7, 2);
      }
    }
  });

  it('is rounded, not a mosaic, closer than its cells, and never brighter than they are', async () => {
    const r = await world(360, 180, (x, y) => (x === 185 && y === 80 ? 100 : 0));
    const { g, info } = await filled(r);
    // Two levels finer than the cells are asked for.
    expect(512 * 2 ** info.maxZoom).toBeGreaterThan(360 * 4);
    const z = info.maxZoom;
    const n = 2 ** z;
    const t = (await g.tile(z, Math.floor((185.5 / 360) * n), Math.floor(((1 - Math.asinh(Math.tan((9.5 * Math.PI) / 180)) / Math.PI) / 2) * n), 1))!;
    const row = Math.floor(t.reduce((b, v, i) => (v > t[b] ? i : b), 0) / TILE);
    const line = [...t.subarray(row * TILE, (row + 1) * TILE)].filter((v) => v > 0);
    const top = Math.max(...line);
    expect(top).toBeLessThanOrEqual(info.top);
    // It rises and falls over several texels.
    expect(new Set(line).size).toBeGreaterThan(3);
  });

  it('keeps the whole when it is drawn in tiles, and a line stays where it is', async () => {
    const r = await world(1440, 720, (x, y) => (x === 725 && y > 200 && y < 500 ? 1000 : 0));
    const { g } = await filled(r);
    const total = 1000 * 299;
    const t = (await g.tile(0, 0, 0, 1))!;
    let sum = 0;
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) sum += t[j * TILE + i] * texelKm2(0, 0, j);
    expect(sum / total).toBeGreaterThan(0.93);
    expect(sum / total).toBeLessThan(1.07);
    // The line's middle, 725.5 cells of a quarter degree from the west, close up.
    const c = (await g.tile(4, 8, 7, 1))!;
    let best = 0;
    for (let i = 0; i < TILE; i++) if (c[256 * TILE + i] > c[256 * TILE + best]) best = i;
    expect((8 + (best + 0.5) / TILE) * 22.5 - 180).toBeCloseTo(725.5 / 4 - 180, 1);
  });

  it('joins at the date line and has nothing where nothing is', async () => {
    const r = await world(360, 180, (x, y) => (y === 90 && (x === 0 || x === 359) ? 5 : 0));
    const { g } = await filled(r);
    const east = (await g.tile(2, 3, 2, 1))!;
    const west = (await g.tile(2, 0, 2, 1))!;
    expect(east[3 * TILE + TILE - 1]).toBeGreaterThan(0);
    expect(west[3 * TILE]).toBeGreaterThan(0);
    expect(await g.tile(3, 4, 4, 1)).toBeNull();
  });

  it('shows measured numbers as the file has them', async () => {
    const r = await world(360, 180, () => 12);
    const { g } = await filled(r);
    const i = g.look(true);
    expect(i.ranks[10]).toBeCloseTo(12, 3);
    expect(i.top).toBeCloseTo(12, 3);
    const t = (await g.tile(3, 2, 1, 1))!;
    expect(t[100 * TILE + 7] / 12).toBeCloseTo(1, 2);
  });

  it('packs shares into halves without losing the faint ones', () => {
    const back = (h: number) => (h >> 10 ? (1 + (h & 1023) / 1024) * 2 ** ((h >> 10) - 15) : ((h & 1023) / 1024) * 2 ** -14);
    for (const v of [1, 0.3, 1e-3, 3e-6]) expect(back(toHalf(v)) / v).toBeCloseTo(1, 1);
    const p = packTile(Float32Array.of(0, 1, 1e-12, 30));
    expect(p[0]).toBe(0);
    expect(back(p[1])).toBe(TILE_SCALE);
    expect(p[2]).toBe(1);
    expect(back(p[3]) / TILE_SCALE).toBeCloseTo(30, 1);
  });
});

describe('rasters of billions of cells', () => {
  it('are added up in blocks with an exact total', async () => {
    const r = await world(720, 360, (x, y) => (x * 7 + y * 13) % 5);
    let sum = 0;
    for (let y = 0; y < 360; y++) for (let x = 0; x < 720; x++) sum += (x * 7 + y * 13) % 5;
    const a = await rasterPlaces(r, 'made up', 'value', null, { blockCells: 100_000, keep: 100 });
    expect(a.block).toBe(8);
    expect(a.sum).toBe(sum);
    expect(a.places.columns[0].data.reduce((p, q) => p + q, 0)).toBe(sum);
    expect(a.filled).toBe(720 * 360 * 0.8);
  });
});
