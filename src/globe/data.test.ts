import { describe, expect, it } from 'vitest';
import { cellOf } from './cells';
import { GlobeData, measured, NO_FILTER, sortOrder } from './data';
import { CellSink, PlaceSink, readTable, type TableResult } from './places';
import type { RegionSet } from './regions';

const rnd = (seed: number) => {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
};
const sq = (x0: number, y0: number, x1: number, y1: number) => Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1]);
const twoLands: RegionSet = {
  source: 'test',
  regions: [
    { id: 'WST', name: 'West', at: [5, 5] },
    { id: 'EST', name: 'East', at: [15, 5] },
  ],
  shapes: [[[sq(0, 0, 10, 10)]], [[sq(10, 0, 20, 10)]]],
};

function cloud(n = 20_000) {
  const r = rnd(11);
  const s = new PlaceSink(['people', 'temp']);
  for (let i = 0; i < n; i++) {
    const v = Math.floor(r() * 100);
    s.add(r() * 12 - 1, r() * 24 - 2, 0, (c) => (c === 0 ? v : i % 10 ? r() * 40 - 20 : NaN));
  }
  const d = new GlobeData();
  d.setRegions('countries', twoLands);
  d.setPlaces(s.done('cloud'));
  return d;
}

describe('the rows on the grid', () => {
  it('sorts large whole numbers', () => {
    const r = rnd(4);
    const k = Float64Array.from({ length: 5000 }, () => Math.floor(r() * 2 ** 47));
    const o = sortOrder(k);
    const sorted = [...o].map((i) => k[i]);
    expect(sorted).toEqual([...k].sort((a, b) => a - b));
  });

  it('adds up to the same total at every cell size, filtered or not', () => {
    const d = cloud();
    const check = () => {
      const want = d.total(0);
      for (const o of [0, 3, 6, 9, 14]) {
        const v = d.cellValues(o, { kind: 'sum', column: 0 }, false);
        let sum = 0;
        for (const x of v) if (!Number.isNaN(x)) sum += x;
        expect(sum).toBe(want.sum);
        const rows = new Uint32Array(d.cellCount(o));
        d.cellValues(o, { kind: 'count', column: 0 }, false, rows);
        expect(rows.reduce((a, b) => a + b, 0)).toBe(want.rows);
      }
      return want;
    };
    expect(check().rows).toBe(20_000);
    d.setFilter({ ...NO_FILTER, lat: [2.5, 4.25], lon: [3, 12] });
    const band = check();
    const p = d.places!;
    let rows = 0;
    let sum = 0;
    for (let i = 0; i < p.count; i++) {
      const la = p.lat[i] / 1e7;
      const lo = p.lon[i] / 1e7;
      if (la >= 2.5 && la <= 4.25 && lo >= 3 && lo <= 12) {
        rows++;
        sum += p.columns[0].data[i];
      }
    }
    expect(band.rows).toBe(rows);
    expect(band.sum).toBe(sum);
    d.setFilter(NO_FILTER);
    expect(check().rows).toBe(20_000);
  });

  it('puts a row into the cell its place is in', () => {
    const d = cloud(500);
    const cells = d.cells(9);
    const p = d.places!;
    const seen = new Set<number>();
    for (let i = 0; i < p.count; i++) seen.add(cellOf(9, p.lat[i] / 1e7, p.lon[i] / 1e7));
    expect([...cells]).toEqual([...seen].sort((a, b) => a - b));
  });

  it('gives every cell its coarser cell with the next size', () => {
    const d = cloud(3000);
    const l = d.level(8, { kind: 'sum', column: 0 }, { kind: 'count', column: 0 });
    const up = d.cellValues(7, { kind: 'sum', column: 0 }, false);
    const cells = d.cells(8);
    const parents = d.cells(7);
    for (let i = 0; i < cells.length; i++) expect(l.ph[i]).toBe(up[parents.indexOf(Math.floor(cells[i] / 4))]);
    expect(l.parent.h).toEqual(d.scale(7, { kind: 'sum', column: 0 }));
  });

  it('never rescales when filtering', () => {
    const d = cloud();
    const m = { kind: 'sum', column: 0 } as const;
    const before = d.level(6, m, m).scale;
    d.setFilter({ ...NO_FILTER, regions: ['WST'] });
    expect(d.level(6, m, m).scale).toEqual(before);
  });

  it('splits by country without losing a row', () => {
    const d = cloud();
    const all = d.total(0);
    const by = d.byRegion('countries', 0)!;
    expect(by.regions[0].rows + by.regions[1].rows + by.none.rows).toBe(all.rows);
    expect(by.regions[0].sum + by.regions[1].sum + by.none.sum).toBe(all.sum);
    expect(by.none.rows).toBeGreaterThan(0);
    d.setFilter({ ...NO_FILTER, regions: ['EST'] });
    expect(d.total(0)).toEqual(by.regions[1]);
    d.setFilter({ ...NO_FILTER, regions: ['EST', 'WST'] });
    expect(d.total(0).rows).toBe(by.regions[0].rows + by.regions[1].rows);
    d.setFilter({ ...NO_FILTER, regions: ['EST'], ring: [12, 2, 14, 2, 14, 4, 12, 4] });
    const inBox = d.total(0).rows;
    d.setFilter({ ...NO_FILTER, lat: [2, 4], lon: [12, 14] });
    expect(d.total(0).rows).toBe(inBox);
  });

  it('keeps rows without a value out of the average, not out of the count', () => {
    const d = cloud(1000);
    const t = d.total(1);
    expect(t.rows).toBe(1000);
    expect(t.valued).toBe(900);
    expect(measured(t, 'avg')).toBeCloseTo(t.sum / 900, 9);
    expect(measured(t, 'count')).toBe(1000);
    // Values below zero lower the foot of the scale.
    expect(d.scale(5, { kind: 'avg', column: 1 })[0]).toBeLessThan(0);
  });

  it('filters a band over the date line and all the way round', () => {
    const s = new PlaceSink([]);
    for (const lo of [-179, -90, 0, 90, 179]) s.add(0, lo, 0, () => 0);
    const d = new GlobeData();
    d.setPlaces(s.done('x'));
    d.setFilter({ ...NO_FILTER, lon: [170, 190] });
    expect(d.total(-1).rows).toBe(2);
    d.setFilter({ ...NO_FILTER, lon: [25, 385] });
    expect(d.total(-1).rows).toBe(5);
    d.setFilter({ ...NO_FILTER, lon: [25, 384] });
    expect(d.total(-1).rows).toBe(5);
    d.setFilter({ ...NO_FILTER, lon: [25, 355] });
    expect(d.total(-1).rows).toBe(4);
  });
});

describe('cells that carry their country', () => {
  it('keep every total and every country total', () => {
    const r = rnd(9);
    const s = new CellSink(7);
    const want = [0, 0, 0];
    for (let i = 0; i < 200_000; i++) {
      const la = r() * 10;
      const lo = r() * 24 - 2;
      const c = lo < 0 ? -1 : lo < 10 ? 0 : lo < 20 ? 1 : -1;
      const v = Math.floor(r() * 9) + 1;
      want[c + 1] += v;
      s.add(cellOf(7, la, lo), c, v);
    }
    const d = new GlobeData();
    d.setRegions('countries', twoLands);
    d.setPlaces(s.places('grid', 'people', ['WST', 'EST']));
    const by = d.byRegion('countries', 0)!;
    expect([by.none.sum, by.regions[0].sum, by.regions[1].sum]).toEqual(want);
    expect(d.total(0).sum).toBe(want[0] + want[1] + want[2]);
  });
});

describe('reading tables', () => {
  /** In pieces cut anywhere, as a file streams in. */
  const read = async (text: string): Promise<TableResult> => {
    const parts: string[] = [];
    for (let i = 0; i < text.length; i += 7) parts.push(text.slice(i, i + 7));
    return readTable(parts, 'test.csv');
  };

  it('keeps every number column, and says which one weighs', async () => {
    const r = await read('name,lat,lon,people,value\r\nA,60.5,24.5,10,1\r\n"B, big",61,25,20,\r\nC,bad,3,1,1\r\n');
    if (r.kind !== 'places') throw new Error(r.kind);
    expect(r.places.count).toBe(2);
    expect(r.places.rows).toBe(3);
    expect(r.places.skipped).toBe(1);
    expect(r.places.columns.map((c) => c.name)).toEqual(['people', 'value']);
    expect(r.weight).toBe(1);
    expect([...r.places.columns[0].data]).toEqual([10, 20]);
    expect(r.places.columns[1].data[1]).toBeNaN();
  });

  it('reads places written any way, and decimal commas', async () => {
    const a = await read('ort;wert\nnowhere; 3\n31U DQ 52 11;4\n');
    if (a.kind !== 'places') throw new Error(a.kind);
    expect(a.places.count).toBe(1);
    expect(a.places.columns[0].data[0]).toBe(4);
    const b = await read('breite;länge;wert\n48,85;2,35;3,5\n');
    if (b.kind !== 'places') throw new Error(b.kind);
    expect(b.places.lat[0]).toBe(488500000);
    expect(b.places.columns[0].data[0]).toBe(3.5);
  });

  it('knows a table of countries, with years and with a preamble', async () => {
    const a = await read('Entity,Code,Year,Population\nFinland,FIN,2020,5.5\nFinland,FIN,2021,5.6\nWorld,,2021,7900\n');
    if (a.kind !== 'regions') throw new Error(a.kind);
    expect(a.table.columns).toEqual(['Population']);
    expect(a.table.times).toEqual(['2020', '2021']);
    expect(a.table.rows).toHaveLength(3);
    expect(a.table.rows[1]).toEqual({ key: 'Finland', code: 'FIN', time: 1, values: [5.6] });
    const b = await read('"Data Source","Indicators",\n\n"Last Updated","2026"\n\n"Country Name","Country Code","2023","2024"\n"Aruba","ABW","1","2"\n');
    if (b.kind !== 'regions') throw new Error(b.kind);
    expect(b.table.columns).toEqual(['2023', '2024']);
    expect(b.table.rows[0].values).toEqual([1, 2]);
    // A column called location that holds names, not places.
    const c = await read('location,value\nFinland,1\nSweden,2\n');
    expect(c.kind).toBe('regions');
  });

  it('reads GeoJSON points and shapes', async () => {
    const p = await read(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { n: 3, who: 'x' }, geometry: { type: 'Point', coordinates: [24, 60, 100] } }] }));
    if (p.kind !== 'places') throw new Error(p.kind);
    expect(p.places.alt![0]).toBe(100);
    expect(p.places.columns).toHaveLength(1);
    const s = await read(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { name: 'Box', v: 4 }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] } },
          { type: 'Feature', properties: { name: 'Two', v: '5' }, geometry: { type: 'MultiPolygon', coordinates: [[[[4, 0], [5, 0], [5, 1]]], [[[7, 0], [8, 0], [8, 1]]]] } },
        ],
      }),
    );
    if (s.kind !== 'shapes') throw new Error(s.kind);
    expect(s.columns).toEqual(['v']);
    expect(s.set.regions.map((r) => [r.name, r.values!.v])).toEqual([['Box', 4], ['Two', 5]]);
    expect(s.set.shapes[0][0][0]).toHaveLength(8);
    expect(s.set.shapes[1]).toHaveLength(2);
  });

  it('says why it could not', async () => {
    expect(await read('a,b\n1,2\n')).toEqual({ kind: 'error', error: 'noColumns' });
    expect(await read('  \n')).toEqual({ kind: 'error', error: 'noRows' });
    expect(await read('{nope')).toEqual({ kind: 'error', error: 'notGeoJson' });
  });
});
