import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cellCentre, cellOf, cellSize, MAX_ORDER } from './cells';
import { EMPTY, layoutCells, packValues } from './columnsMesh';
import { autoOrder, CELL_PX, findKey, heightOf, wantedOrder } from './columnsView';
import { GlobeData } from './data';
import { DataHost, transfers, type Asset } from './dataHost';
import { findRegions } from './findRegions';
import { geodeticToEcef, WGS84 } from './geodesy';
import { RAMPS, rampAt } from './ramps';

describe('the size of columns follows the zoom', () => {
  it('asks for cells of a set width on screen', () => {
    for (const order of [3, 9, 15]) expect(wantedOrder(cellSize(order) / CELL_PX)).toBeCloseTo(order, 9);
  });

  it('never flips to and fro while the view rests or trembles near a border', () => {
    let shown: number | null = null;
    let changes = 0;
    for (let i = 0; i < 2000; i++) {
      const next: number = autoOrder(8.5 + Math.sin(i * 1.7) * 0.15, shown, 22);
      if (shown !== null && next !== shown) changes++;
      shown = next;
    }
    expect(changes).toBe(0);
  });

  it('goes one way through a steady zoom, and no finer than the data', () => {
    let shown: number | null = null;
    let last = -1;
    for (let w = 0; w < 20; w += 0.01) {
      shown = autoOrder(w, shown, 9);
      expect(shown).toBeGreaterThanOrEqual(last);
      last = shown;
    }
    expect(shown).toBe(9);
    expect(autoOrder(12, 15, 9)).toBe(9);
  });

  it('gives a value twice as large twice the height above the foot, or the root of it when raised', () => {
    const foot = heightOf(0, [0, 100], { height: 10, curve: 1 });
    expect(heightOf(100, [0, 100], { height: 10, curve: 1 }) - foot).toBeCloseTo(2 * (heightOf(50, [0, 100], { height: 10, curve: 1 }) - foot), 9);
    expect(heightOf(25, [0, 100], { height: 10, curve: 0.5 }) - foot).toBeCloseTo(5, 9);
    // Above the full value it keeps growing: no two different values look the same.
    expect(heightOf(300, [0, 100], { height: 10, curve: 1 }) - foot).toBeCloseTo(30, 9);
  });
});

describe('columns laid out for the GPU', () => {
  const keys = Float64Array.from([...new Set(Array.from({ length: 4000 }, (_, i) => cellOf(9, -60 + ((i * 7.31) % 120), -180 + ((i * 13.77) % 360))))].sort((a, b) => a - b));
  const l = layoutCells(9, keys);

  it('puts every cell in one run, at its place to the centimetre, and its coarser cell with it', () => {
    let n = 0;
    for (const r of l.runs) {
      expect(r.first).toBe(n);
      n += r.count;
      for (const i of [r.first, r.first + r.count - 1]) {
        for (const [order, key, o] of [
          [9, keys[i], 0],
          [8, Math.floor(keys[i] / 4), 3],
        ]) {
          const [la, lo] = cellCentre(order, key);
          const p = geodeticToEcef(WGS84, la, lo, 0);
          const q = [0, 1, 2].map((k) => r.centre[k] + l.places[i * 6 + o + k]);
          expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])).toBeLessThan(0.1);
          expect(Math.hypot(...[0, 1, 2].map((k) => l.places[i * 6 + o + k]))).toBeLessThan(r.reach + cellSize(9) * 2);
        }
      }
    }
    expect(n).toBe(keys.length);
  });

  it('finds a cell, and says when there is none', () => {
    expect(findKey(keys, keys[17])).toBe(17);
    expect(findKey(keys, keys[17] + 0.5)).toBe(-1);
    expect(findKey(new Float64Array(0), 3)).toBe(-1);
  });

  it('marks cells with nothing kept instead of showing them as zero', () => {
    const d = new GlobeData();
    d.setPlaces({ name: 'a', count: 2, rows: 2, skipped: 0, lat: Int32Array.of(10e7, 40e7), lon: Int32Array.of(10e7, 40e7), alt: null, columns: [] });
    d.setFilter({ set: 'countries', regions: [], lat: [0, 20], lon: null, ring: null });
    const v = packValues(d.level(5, { kind: 'count', column: 0 }, { kind: 'count', column: 0 }));
    expect([v.values[0], v.values[4]].sort((a, b) => a - b)).toEqual([Math.fround(EMPTY), 1]);
  });
});

describe('colours', () => {
  it('get steadily lighter in every scale, so more reads as more', () => {
    for (const id of Object.keys(RAMPS) as Array<keyof typeof RAMPS>) {
      let last = -1;
      for (let i = 0; i <= 40; i++) {
        const lum = rampAt(id, i / 40).reduce((a, c, k) => a + [0.2126, 0.7152, 0.0722][k] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), 0);
        expect(lum).toBeGreaterThan(last);
        last = lum;
      }
    }
  });
});

describe('the data worker', () => {
  const asset = async (a: Asset) => {
    const b = readFileSync(new URL(`../assets/globe/${a}.bin`, import.meta.url));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  const host = new DataHost(asset);
  const file = (name: string, text: string) => new File([text], name);

  it('opens the shipped people of the world: all of them, and each country its own', async () => {
    const m = await host.on.sample({});
    if (m.kind !== 'places') throw new Error('no rows');
    expect(m.columns[0].tally.sum).toBeGreaterThan(8.1e9);
    expect(m.columns[0].tally.sum).toBeLessThan(8.3e9);
    expect(m.credit?.text).toMatch(/CC BY 4.0/);
    const by = (await host.on.byRegion({ set: 'countries', column: 0, all: true }))!;
    const added = by.tallies.reduce((a, x) => a + x.sum, 0) + by.none.sum;
    expect(Math.round(added)).toBe(Math.round(m.columns[0].tally.sum));
    const fin = by.tallies[by.ids.indexOf('FIN')].sum;
    expect(fin).toBeGreaterThan(5.4e6);
    expect(fin).toBeLessThan(5.7e6);
    const f = await host.on.filter({ filter: { set: 'countries', regions: ['FIN'], lat: null, lon: null, ring: null }, column: 0 });
    expect(Math.round(f.kept.sum)).toBe(Math.round(fin));
    expect(f.all.sum).toBe(m.columns[0].tally.sum);
  }, 60_000);

  it('adds every cell size up to the same total', async () => {
    await host.on.filter({ filter: { set: 'countries', regions: [], lat: null, lon: null, ring: null }, column: 0 });
    const sums: number[] = [];
    for (const order of [2, 5, 9]) {
      const a = (await host.on.level({ order, height: { kind: 'sum', column: 0 }, colour: { kind: 'sum', column: 0 }, layout: true }))!;
      let s = 0;
      for (let i = 0; i < a.values.values.length; i += 4) s += a.values.values[i];
      sums.push(s);
      expect(transfers('level', a).length).toBe(4);
    }
    for (const s of sums) expect(Math.abs(s / sums[0] - 1)).toBeLessThan(1e-6);
  }, 60_000);

  it('reads a table, says how many rows had no place, and names what is under a cell', async () => {
    const m = await host.on.file({ file: file('a.csv', 'lat,lon,value\n60.17,24.94,3\n60.17,24.94,4\nx,y,1\n'), lang: 'en' });
    if (m.kind !== 'places') throw new Error('no rows');
    expect([m.count, m.skipped, m.columns[0].tally.sum]).toEqual([2, 1, 7]);
    expect(m.heat!.count).toBe(1);
    const c = await host.on.cell({ order: 12, key: cellOf(12, 60.17, 24.94) });
    expect(c.country).toBe('FIN');
    expect(c.near?.name).toBe('Helsinki');
    expect((await host.on.file({ file: file('b.csv', 'a,b\n1,2\n'), lang: 'en' })).kind).toBe('error');
    expect(await host.on.file({ file: file('c.tif', 'no picture'), lang: 'en' })).toEqual({ kind: 'error', error: 'format' });
    await host.on.clear({});
    expect(await host.on.level({ order: MAX_ORDER, height: { kind: 'count', column: 0 }, colour: { kind: 'count', column: 0 }, layout: true })).toBeNull();
  });

  it('knows countries by name in the asked language, and provinces', async () => {
    const de = await host.on.regions({ set: 'countries', lang: 'de' });
    expect(findRegions(de, 'deutsch')[0].id).toBe('DEU');
    expect(findRegions(de, 'Germany')[0].id).toBe('DEU');
    expect(findRegions(de, 'fr')[0].id).toBe('FRA');
    expect(findRegions(de, 'qqqq')).toEqual([]);
    expect(await host.on.pick({ set: 'countries', lat: 52.5, lon: 13.4, reach: 0 })).toBe('DEU');
    const p = await host.on.regions({ set: 'provinces', lang: 'en' });
    expect(findRegions(p, 'bavaria')[0].name).toBe('Bavaria');
  }, 60_000);

  it('answers with the shapes of a file, and its cells never lose their own country', async () => {
    const g = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Box', value: 5 }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] } }] };
    const m = await host.on.file({ file: file('s.geojson', JSON.stringify(g)), lang: 'en' });
    if (m.kind !== 'shapes') throw new Error('no shapes');
    expect(m.regions[0].name).toBe('Box');
    expect(await host.on.pick({ set: 'file', lat: 5, lon: 5, reach: 0 })).toBe(m.regions[0].id);
    const mesh = await host.on.mesh({ set: 'file', fine: true });
    expect(mesh.ids).toEqual([m.regions[0].id]);
    expect(mesh.mesh.indices.length).toBeGreaterThan(0);
  });
});
