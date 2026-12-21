import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cameraFrame } from './camera';
import { DataHost, type Asset, type PlacesMeta, type TracksMeta } from './dataHost';
import { midOf, onScale, scaleEnds, scaleTable, TABLE, type DensityScale } from './densityGl';
import { WGS84 } from './geodesy';
import { TILE, TILE_SCALE } from './grid';
import { moverAt } from './moveGl';
import { E7 } from './places';
import { EVERY_TRACK } from './tracks';
import type { TracksInfo } from './tracks';

const asset = async (a: Asset): Promise<ArrayBuffer> => {
  const b = readFileSync(new URL(`../assets/globe/${a}.bin`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
};
const enc = (s: string) => new TextEncoder().encode(s);

function tar(files: Array<[string, Uint8Array]>): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    const h = new Uint8Array(512);
    const put = (at: number, s: string) => [...s].forEach((c, i) => (h[at + i] = c.charCodeAt(0)));
    put(0, name);
    put(124, `${data.length.toString(8).padStart(11, '0')}\0`);
    put(156, '0');
    put(257, 'ustar\0');
    parts.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  const all = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const b of parts) {
    all.set(b, at);
    at += b.length;
  }
  return all;
}

const DAY = 1_797_724_800;
/** Flies east along 50 north for an hour, ten degrees, a position every ten seconds. */
const flight = (icao: string, type: string, call: string, lon: number, start: number) =>
  gzipSync(
    JSON.stringify({
      icao,
      t: type,
      timestamp: DAY,
      trace: Array.from({ length: 361 }, (_, i) => [start + i * 10, 50 + Math.sin(i / 30) * 0.2, lon + i / 36, 30_000, 400, 90, 0, 0, i ? null : { flight: call }, 'adsb_icao', 30_000]),
    }),
  );

const day = tar([
  ['./README.txt', enc('Data by adsb.lol contributors, ODbL')],
  ['./traces/01/trace_full_000001.json', flight('000001', 'A320', 'DLH1', 0, 3600)],
  ['./traces/02/trace_full_000002.json', flight('000002', 'B738', 'RYR2', 10, 7200)],
  ['./traces/03/trace_full_000003.json', enc('broken')],
]);

const words = { km: 'km', hours: 'h' };

describe('a day of flights, from the archive to the map', () => {
  const host = new DataHost(asset);
  let meta: TracksMeta;

  it('is read from the parts of the archive, with its credit', async () => {
    const files = [new File([day.slice(3000)], 'day.tar.ab'), new File([day.slice(0, 3000)], 'day.tar.aa')];
    const r = await host.on.traces({ files, words });
    if (r.kind !== 'tracks') throw new Error(r.kind);
    meta = r;
    expect(r.info).toMatchObject({ crafts: 2, legs: 2, read: 722 });
    expect(r.cut).toEqual([]);
    expect(r.places!.credit?.text).toMatch(/adsb\.lol.*ODbL/);
    expect(r.info.to - r.info.from).toBe(7200);
    // Two flights of ten degrees on 50 north, about 716 kilometres each and a little for the swerves.
    expect(r.places!.columns[0].tally.sum).toBeGreaterThan(1430);
    expect(r.places!.columns[0].tally.sum).toBeLessThan(1520);
    expect(r.places!.columns[1].tally.sum).toBeCloseTo(2, 3);
  });

  it('says which part is missing, and that a day ends early', async () => {
    const other = new DataHost(asset);
    expect(await other.on.traces({ files: [new File([day.slice(3000)], 'day.tar.ab')], words })).toMatchObject({ kind: 'error', error: 'missingParts', detail: 'day.tar.aa' });
    const cut = await other.on.traces({ files: [new File([day.slice(0, day.length - 2100)], 'day.tar.aa')], words });
    expect(cut).toMatchObject({ kind: 'tracks', cut: ['day.tar'] });
    expect(await other.on.traces({ files: [new File([enc('no tar at all'.repeat(100))], 'day.tar')], words })).toMatchObject({ kind: 'error', error: 'archive' });
  });

  it('counts by type, hour and height, and by country, without losing any', async () => {
    const a = (await host.on.trackFilter({ filter: { ...EVERY_TRACK, types: ['A320'] }, gap: 1800 }))!;
    expect(a.places!.columns[0].tally.sum).toBeCloseTo(meta.places!.columns[0].tally.sum / 2, -1);
    expect((await host.on.trackFilter({ filter: { ...EVERY_TRACK, hours: [1, 2] }, gap: 1800 }))!.places!.columns[1].tally.sum).toBeCloseTo(1, 1);
    expect((await host.on.trackFilter({ filter: { ...EVERY_TRACK, alt: [0, 5000] }, gap: 1800 }))!.places).toBeNull();
    const all = (await host.on.trackFilter({ filter: EVERY_TRACK, gap: 1800 }))!.places as PlacesMeta;
    const by = (await host.on.byRegion({ set: 'countries', column: 0, all: true }))!;
    expect(by.tallies.reduce((x, t) => x + t.sum, 0) + by.none.sum).toBeCloseTo(all.columns[0].tally.sum, 6);
    expect(by.tallies[by.ids.indexOf('DEU')].sum).toBeGreaterThan(300);
  });

  it('plays: the pointer finds the aircraft where it is at that moment', async () => {
    const { base }: TracksInfo = meta.info;
    const m = (await host.on.moving({ from: DAY + 5000, to: DAY + 5600 }))!;
    const now = DAY + 5400 - base;
    // Half way: 180 positions in, five degrees east.
    const f = cameraFrame(WGS84, { lat: 50, lon: 5, height: 0, range: 500_000, heading: 0, tilt: 0 }, 800, 600);
    const look = { height: 0, gap: 1800 };
    const leg = moverAt(m.pieces, m.count, f, now, 400, 300, 40, look, EVERY_TRACK, null);
    expect(leg).toBeGreaterThanOrEqual(0);
    expect(await host.on.leg({ leg })).toMatchObject({ label: 'DLH1', craft: { type: 'A320' } });
    expect(moverAt(m.pieces, m.count, f, now, 100, 100, 40, look, EVERY_TRACK, null)).toBe(-1);
    expect(moverAt(m.pieces, m.count, f, now, 400, 300, 40, look, { ...EVERY_TRACK, alt: [0, 1000] }, null)).toBe(-1);
    expect(moverAt(m.pieces, m.count, f, now, 400, 300, 40, look, EVERY_TRACK, new Uint8Array(8))).toBe(-1);
    // From the other side of the earth it is hidden.
    const far = cameraFrame(WGS84, { lat: -50, lon: -175, height: 0, range: 12_000_000, heading: 0, tilt: 0 }, 800, 600);
    expect(moverAt(m.pieces, m.count, far, now, 400, 300, 40, look, EVERY_TRACK, null)).toBe(-1);
  });
});

describe('a table that says who and when', () => {
  it('makes paths beside its rows', async () => {
    const host = new DataHost(asset);
    const rows = Array.from({ length: 40 }, (_, i) => `${i % 2 ? 'one' : 'two'},${i * 30},${10 + i * 0.01},${i % 2 ? 20 : 21}`);
    const m = await host.on.file({ file: new File([`name,time,lat,lon\n${rows.join('\n')}`], 'ships.csv'), lang: 'en' });
    if (m.kind !== 'places') throw new Error(m.kind);
    expect(m.count).toBe(40);
    expect(m.tracks?.info).toMatchObject({ legs: 2, air: false });
    // Its own rows stay what is counted.
    expect(m.tracks?.places).toBeNull();
    const lat = (await host.on.trackLevel({ level: 0 }))!;
    expect(lat.count).toBeGreaterThanOrEqual(4);
    expect(E7).toBe(1e7);
  });
});

describe('a grid file, opened', () => {
  it('is shown whole and counted in cells', async () => {
    const host = new DataHost(asset);
    const w = 720;
    const rows = Array.from({ length: 360 }, (_, y) => Array.from({ length: w }, (_x, x) => (y > 100 && y < 110 && x > 300 && x < 400 ? 3 : 0)).join(' '));
    const m = await host.on.file({ file: new File([`ncols ${w}\nnrows 360\nxllcorner -180\nyllcorner -90\ncellsize 0.5\n${rows.join('\n')}`], 'ship-density.asc'), lang: 'en' });
    if (m.kind !== 'places') throw new Error(m.kind);
    expect(m.grid).toMatchObject({ width: 720, height: 360, unitless: true, measured: false, block: 1, filled: 9 * 99 });
    expect(m.columns[0].tally.sum).toBe(9 * 99 * 3);
    const t = (await host.on.gridTile({ z: 0, x: 0, y: 0 }))!;
    expect(t.length).toBe(TILE * TILE);
    expect(Math.max(...t.subarray(0, 100_000))).toBeLessThanOrEqual(0x7bff);
    expect(await host.on.gridTile({ z: 2, x: 3, y: 3 })).toBeNull();
    expect((await host.on.gridLook({ measured: true }))!.top).toBeCloseTo(3, 4);
    await host.on.clear({});
    expect(await host.on.gridTile({ z: 0, x: 0, y: 0 })).toBeNull();
    expect(TILE_SCALE).toBe(1024);
  });
});

describe('how busy a place is, as a colour', () => {
  // A thousand quiet places and a few busy ones, as traffic is.
  const ranks = Float32Array.from({ length: 1001 }, (_, i) => 10 ** ((i / 1000) * 6 - 2));
  const log: DensityScale = { ranks, kind: 'log' };
  const rank: DensityScale = { ranks, kind: 'rank' };
  it('rises steadily from the quietest to the busiest', () => {
    for (const s of [log, rank]) {
      const t = scaleTable(s);
      expect(t.length).toBe(TABLE);
      expect(t[0]).toBe(0);
      expect(t[TABLE - 1]).toBe(1);
      for (let i = 1; i < TABLE; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
    }
  });
  it('by multiples: ten times more is always a step, and a larger one where it is busy', () => {
    const [lo, hi] = scaleEnds(log);
    const at = [1, 10, 100, 1000, 10_000].map((k) => onScale(log, lo * k * 1.0001));
    for (let i = 2; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThan(at[i - 1] - at[i - 2]);
    expect(onScale(log, midOf(log))).toBeCloseTo(0.5, 3);
    // Room above the busiest thousandth, but never in data that is even all over.
    expect(hi).toBeGreaterThan(log.ranks[999] * 2);
    const even: DensityScale = { ranks: new Float32Array(1001).fill(5), kind: 'log' };
    expect(onScale(even, 5)).toBe(1);
  });
  it('by rank: the middle place has the middle colour', () => {
    const skew: DensityScale = { ranks: Float32Array.from({ length: 1001 }, (_, i) => (i < 900 ? 1 + i / 1000 : 1e6 * (i - 890))), kind: 'rank' };
    expect(onScale(skew, skew.ranks[500])).toBeCloseTo((0.5 - 0.05) / 0.949, 2);
  });
});
