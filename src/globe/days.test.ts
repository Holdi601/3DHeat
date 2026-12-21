import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cellArea } from './cells';
import { BANDS, CellPicture, Days, isDay, writeDay } from './days';
import { TILE } from './grid';
import { LegSink, type TraceRow } from './traces';
import { TrackSet } from './tracks';

const T0 = 1_797_724_800;
function day(shift: number, alt: number, lon = 0): TrackSet {
  const sink = new LegSink(1, true);
  sink.add(
    { id: 'abc', type: 'A320' },
    Array.from({ length: 200 }, (_, i): TraceRow => ({ time: T0 + shift + i * 10, lat: 50 + i * 0.01, lon: lon + i * 0.01, alt, speed: 200, track: 45, stale: false, leg: false, callsign: 'DLH1', source: 'adsb' })),
  );
  return new TrackSet([sink.done()], 1, true);
}

describe('a day of traffic as a small file', () => {
  it('comes back with every kilometre, and days add up', async () => {
    const a = day(0, 10_000);
    const b = day(86_400, 500);
    const days = new Days();
    const wa = await writeDay(a, 'one', 1800, null, { text: 'somebody', href: 'https://example.org' });
    const wb = await writeDay(b, 'two', 1800, null);
    expect(await days.add(wa.slice().buffer as ArrayBuffer)).toBe('added');
    expect(await days.add(wa.slice().buffer as ArrayBuffer)).toBe('twice');
    expect(await days.add(wb.slice().buffer as ArrayBuffer)).toBe('added');
    const km = (s: TrackSet) => s.info(1800).byHour.reduce((x, y) => x + y, 0);
    const p = days.places(0, BANDS.length, 'both', { km: 'km', hours: 'h' });
    const sum = p.columns[0].data.reduce((x, y) => x + y, 0);
    expect(Math.abs(sum - km(a) - km(b))).toBeLessThan(p.count * 0.1);
    expect(p.columns[1].data.reduce((x, y) => x + y, 0)).toBeCloseTo((2 * 1990) / 3600, 1);
    expect(p.credit?.text).toBe('somebody');
    const band = days.byBand();
    expect(band[0]).toBeCloseTo(band[4], 6);
    expect(band[1] + band[2] + band[3]).toBe(0);
    expect(days.places(4, 5, 'high', { km: 'km', hours: 'h' }).columns[0].data.reduce((x, y) => x + y, 0)).toBeCloseTo(band[4], 6);
    expect(days.summary()).toMatchObject({ legs: 2, crafts: 2, types: [{ key: 'A320', legs: 2 }], airlines: [{ key: 'DLH', legs: 2 }] });
  });

  it('refuses other files', async () => {
    expect(await new Days().add(new ArrayBuffer(200))).toBe('unreadable');
    const whole = await writeDay(day(0, 500), 'one', 1800, null);
    const raw = inflateRawSync(whole.subarray(5));
    const cut = deflateRawSync(raw.subarray(0, raw.length - 3));
    const days = new Days();
    expect(await days.add(Uint8Array.from([...whole.subarray(0, 5), ...cut]).buffer)).toBe('unreadable');
    expect(days.byBand().every((km) => km === 0)).toBe(true);
    expect(isDay('2026-12-20.h3dday')).toBe(true);
    expect(isDay('2026-12-20.tar')).toBe(false);
  });

  it('is a picture with the same density as its cells', () => {
    const lat = Int32Array.of(50e7);
    const lon = Int32Array.of(10e7);
    const pic = new CellPicture(9, lat, lon, Float64Array.of(100));
    expect(pic.top).toBeCloseTo((100 * 1e6) / cellArea(9), 9);
    const n = 2 ** 5;
    const x = Math.floor((190 / 360) * n);
    const y = Math.floor(((1 - Math.asinh(Math.tan((50 * Math.PI) / 180)) / Math.PI) / 2) * n);
    const t = pic.tile(5, x, y)!;
    expect(t.reduce((a, b) => Math.max(a, b), 0)).toBeCloseTo(1, 6);
    // The cell's ground, counted in texels, is a cell's area.
    let m2 = 0;
    for (let j = 0; j < TILE; j++) {
      const la = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + 0.5) / TILE)) / n)));
      const side = (40_075_017 * Math.cos(la)) / n / TILE;
      for (let i = 0; i < TILE; i++) m2 += t[j * TILE + i] * side * side;
    }
    expect(m2 / cellArea(9)).toBeCloseTo(1, 1);
    expect(pic.tile(5, 0, 0)).toBeNull();
  });
});
