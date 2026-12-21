import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeRegions, inflateRaw, inRing, packHeader, plain, regionArea, RegionIndex, RegionNames, type RegionSet } from './regions';

const asset = async (f: string) => {
  const b = readFileSync(resolve(__dirname, '../assets/globe', f));
  return inflateRaw(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};
const load = async (f: string) => decodeRegions(await asset(f));

describe('the shipped shapes', async () => {
  const fine = await load('countries-10m.bin');
  const coarse = await load('countries-50m.bin');
  const index = new RegionIndex(fine);
  const id = (lat: number, lon: number, reach = 0) => fine.regions[index.at(lat, lon, reach)]?.id ?? null;

  it('hold every country, the coarse ones among the fine', () => {
    expect(fine.regions.length).toBeGreaterThan(250);
    const ids = new Set(fine.regions.map((r) => r.id));
    expect(ids.size).toBe(fine.regions.length);
    for (const r of coarse.regions) expect(ids.has(r.id), r.id).toBe(true);
    for (const r of fine.regions) {
      expect(r.name).toBeTruthy();
      expect(Math.abs(r.at[0])).toBeLessThanOrEqual(180);
    }
  });

  it('say which country a place is in, near borders too', () => {
    expect(id(60.18, 24.94)).toBe('FIN');
    expect(id(59.94, 30.31)).toBe('RUS');
    expect(id(48.8584, 2.2945)).toBe('FRA');
    expect(id(48.99, -100)).toBe('USA');
    expect(id(49.01, -100)).toBe('CAN');
    // Inside another country: Lesotho, San Marino, the Vatican.
    expect(id(-29.6, 28.2)).toBe('LSO');
    expect(id(43.94, 12.46)).toBe('SMR');
    expect(id(41.9033, 12.4534)).toBe('VAT');
    expect(id(41.9, 12.5)).toBe('ITA');
    // Both sides of the date line, and the south pole.
    expect(id(66, 179)).toBe('RUS');
    expect(id(66.2, -175)).toBe('RUS');
    expect(id(-89, 10)).toBe('ATA');
    expect(id(45, -30)).toBeNull();
  });

  it('take a place a little off the coast to that coast only when asked', () => {
    // North of Kap Arkona on Rügen: step out from the land until no country holds the place.
    let lat = 54.6;
    while (id(lat, 13.43) === 'DEU') lat += 0.001;
    lat += 0.005;
    expect(id(lat, 13.43)).toBeNull();
    expect(id(lat, 13.43, 3000)).toBe('DEU');
    expect(id(lat, 13.43, 100)).toBeNull();
    expect(id(45, -30, 3000)).toBeNull();
  });

  it('agree with a plain point-in-polygon test at random places', () => {
    let s = 5;
    const rnd = () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
    const slow = (lat: number, lon: number) =>
      fine.shapes.findIndex((polys) =>
        polys.some((rings) => {
          let c = false;
          for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1] > lat !== r[j + 1] > lat && lon < r[i] + ((r[j] - r[i]) * (lat - r[i + 1])) / (r[j + 1] - r[i + 1])) c = !c;
          return c;
        }),
      );
    for (let i = 0; i < 300; i++) {
      // Half of them in Europe, where borders are dense.
      const lat = i % 2 ? rnd() * 170 - 85 : 36 + rnd() * 25;
      const lon = i % 2 ? rnd() * 360 - 180 : -10 + rnd() * 45;
      expect(index.at(lat, lon), `${lat}, ${lon}`).toBe(slow(lat, lon));
    }
  });

  it('have the areas the countries have', () => {
    const area = (x: string) => regionArea(fine.shapes[fine.regions.findIndex((r) => r.id === x)]) / 1e12;
    // Land and inland water, millions of square kilometres, within the shapes' generalisation.
    expect(area('DEU')).toBeGreaterThan(0.352);
    expect(area('DEU')).toBeLessThan(0.361);
    expect(area('BRA')).toBeGreaterThan(8.4);
    expect(area('BRA')).toBeLessThan(8.6);
    const all = fine.shapes.reduce((a, p) => a + regionArea(p), 0) / 1e12;
    expect(all).toBeGreaterThan(145);
    expect(all).toBeLessThan(150);
  });

  it('are found by code and by the names tables use', () => {
    const names = new RegionNames(fine, (r) => (r.id === 'DEU' ? ['Deutschland'] : []));
    const at = (t: string) => fine.regions[names.find(t)]?.id ?? null;
    for (const [text, want] of [
      ['FI', 'FIN'], ['fin', 'FIN'], ['246', 'FIN'], ['Finland', 'FIN'], ['France', 'FRA'], ['FR', 'FRA'], ['NO', 'NOR'], ['Deutschland', 'DEU'], ['8', 'ALB'],
      ['United States', 'USA'], ['Russian Federation', 'RUS'], ['Korea, Rep.', 'KOR'], ["Cote d'Ivoire", 'CIV'], ["Côte d'Ivoire", 'CIV'], ['Congo, Dem. Rep.', 'COD'],
      ['BR', 'BRA'], ['AU', 'AUS'], ['Bahamas, The', 'BHS'], ['Czech Republic', 'CZE'], ['UK', 'GBR'], ['Türkiye', 'TUR'], ['XK', 'KOS'], ['St. Lucia', 'LCA'],
    ] as const) expect(at(text), text).toBe(want);
    expect(at('World')).toBeNull();
    expect(at('')).toBeNull();
  });

  it('come with provinces and places', async () => {
    const p = await load('provinces-10m.bin');
    expect(p.regions.length).toBeGreaterThan(4500);
    const ix = new RegionIndex(p);
    expect(p.regions[ix.at(48.14, 11.58)].code).toBe('DE-BY');
    expect(p.regions[ix.at(31, -100)].code).toBe('US-TX');
    const { head } = packHeader<{ places: Array<[string, number, number, string, number, number]> }>(await asset('places.bin'));
    expect(head.places.length).toBeGreaterThan(7000);
    expect(head.places.find((x) => x[0] === 'Helsinki')![3]).toBe('FIN');
  });
});

describe('small helpers', () => {
  it('write names plainly', () => {
    expect(plain('  Côte-d’Ivoire (Republic)')).toBe('cote d ivoire republic');
    expect(plain('The Gambia')).toBe('gambia');
  });
  it('test a drawn ring, over the date line too', () => {
    const box = [170, -10, -170, -10, -170, 10, 170, 10];
    expect(inRing(box, 0, 175)).toBe(true);
    expect(inRing(box, 0, -175)).toBe(true);
    expect(inRing(box, 0, 160)).toBe(false);
    expect(inRing(box, 0, 0)).toBe(false);
    expect(inRing([0, 0, 10, 0, 10, 10, 0, 10], 5, 5)).toBe(true);
  });
  it('index shapes with holes and islands in them', () => {
    const sq = (x0: number, y0: number, x1: number, y1: number) => Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1]);
    const set: RegionSet = {
      source: '',
      regions: [
        { id: 'a', name: 'a', at: [0, 0] },
        { id: 'b', name: 'b', at: [0, 0] },
      ],
      shapes: [[[sq(0, 0, 10, 10), sq(4, 4, 6, 6)]], [[sq(4.5, 4.5, 5.5, 5.5)]]],
    };
    const ix = new RegionIndex(set);
    expect(ix.at(1, 1)).toBe(0);
    expect(ix.at(4.2, 4.2)).toBe(-1);
    expect(ix.at(5, 5)).toBe(1);
    expect(ix.at(11, 5)).toBe(-1);
    expect(regionArea(set.shapes[0])).toBeLessThan(regionArea([[set.shapes[0][0][0]]]));
  });
});
