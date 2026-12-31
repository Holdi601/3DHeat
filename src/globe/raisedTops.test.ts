import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import { geodeticToEcef, WGS84 } from './geodesy';
import { RaisedTops, topGrid } from './raisedTops';
import { COAST_REACH, decodeRegions, inflateRaw, RegionIndex } from './regions';

describe('names on raised countries', async () => {
  const b = readFileSync(resolve(__dirname, '../assets/globe/countries-10m.bin'));
  const set = decodeRegions(await inflateRaw(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer));
  const t0 = workMs();
  const grid = topGrid(new RegionIndex(set), COAST_REACH);
  const took = workMs() - t0;
  const height = new Float32Array(set.regions.length);
  const of = (id: string) => set.regions.findIndex((r) => r.id === id);
  height[of('IND')] = 500_000;
  height[of('LKA')] = 20_000;
  height[of('FRA')] = 50_000;
  const tops = new RaisedTops(grid, height);

  it('is made in moments', () => expect(took).toBeLessThan(5000));

  it('knows how high each place stands', () => {
    expect(tops.top).toBe(500_000);
    expect(tops.at(22, 79)).toBe(500_000);
    expect(tops.at(7.5, 80.7)).toBe(20_000);
    expect(tops.at(30, 69)).toBe(0);
    expect(tops.at(0, 80)).toBe(0);
    // Marseille lies on the edge of the land.
    expect(tops.under(43.3, 5.37)).toBe(50_000);
    // India's far islands are low, as they are drawn; Corsica too, but high enough.
    expect(tops.under(9.17, 92.78)).toBeLessThan(40_000);
    expect(tops.at(42.2, 9.1)).toBe(50_000);
  });

  it('hides a name behind a taller block, and only there', () => {
    const lanka = geodeticToEcef(WGS84, 7.5, 80.7, 20_000);
    const seen = (lat: number, lon: number, h: number) => !tops.hides(geodeticToEcef(WGS84, lat, lon, h), lanka);
    // From the north the whole of India is in between; from the south or straight above nothing is.
    expect(seen(25, 79, 1_000_000)).toBe(false);
    expect(seen(-10, 81, 1_000_000)).toBe(true);
    expect(seen(8, 80.7, 7_000_000)).toBe(true);
    const india = geodeticToEcef(WGS84, 22, 79, 500_000);
    expect(tops.hides(geodeticToEcef(WGS84, 5, 79, 1_500_000), india)).toBe(false);
  });
});
