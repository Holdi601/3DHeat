import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { airlineName, airlineOf } from './airlines';
import { missingParts, tarEntries, TarError, tarGroups } from './tar';
import { GROUND, isTrace, LegSink, metresBetween, NO_HEIGHT, readTrace, thin, traceRows, type RawTrace, type TraceRow } from './traces';
import { EVERY_TRACK, LAST, POINT_BYTES, TrackSet } from './tracks';

/** A tar archive as the published ones are: ustar headers, 512-byte blocks. */
function tar(files: Array<[string, Uint8Array]>): Uint8Array {
  const out: Uint8Array[] = [];
  for (const [name, data] of files) {
    const h = new Uint8Array(512);
    const put = (at: number, s: string) => [...s].forEach((c, i) => (h[at + i] = c.charCodeAt(0)));
    put(0, name);
    put(100, '0000644\0');
    put(124, `${data.length.toString(8).padStart(11, '0')}\0`);
    put(156, name.endsWith('/') ? '5' : '0');
    put(257, 'ustar\0');
    put(263, '00');
    out.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  out.push(new Uint8Array(1024));
  const all = new Uint8Array(out.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const b of out) {
    all.set(b, at);
    at += b.length;
  }
  return all;
}

const enc = (s: string) => new TextEncoder().encode(s);
const blob = (b: Uint8Array) => new Blob([b as Uint8Array<ArrayBuffer>]);

describe('a tar in parts', () => {
  const files: Array<[string, Uint8Array]> = [
    ['./', new Uint8Array(0)],
    ['./a.txt', enc('first')],
    ['./traces/00/trace_full_000001.json', enc('x'.repeat(5000))],
    ['./b.txt', enc('last')],
  ];
  it('reads the same files however it is cut and however little is read at once', async () => {
    const whole = tar(files);
    for (const cut of [whole.length, 100, 3000]) {
      for (const chunk of [600, 1 << 20]) {
        const got: Array<[string, number]> = [];
        const it = tarEntries([blob(whole.slice(0, cut)), blob(whole.slice(cut))], undefined, chunk);
        let r = await it.next();
        for (; !r.done; r = await it.next()) got.push([r.value.name, r.value.data.length]);
        expect(got).toEqual([['./a.txt', 5], ['./traces/00/trace_full_000001.json', 5000], ['./b.txt', 4]]);
        expect(r.value).toEqual({ whole: true });
      }
    }
  });
  it('says when the end is missing, and when it is no tar', async () => {
    const it = tarEntries([blob(tar(files).slice(0, 4000))]);
    let r = await it.next();
    while (!r.done) r = await it.next();
    expect(r.value).toEqual({ whole: false });
    await expect(tarEntries([blob(new Uint8Array(2000).fill(65))]).next()).rejects.toThrow(TarError);
  });
  it('puts parts in order, keeps days apart, and notices a missing part', () => {
    const g = tarGroups([{ name: 'day2.tar.ab' }, { name: 'day1.tar' }, { name: 'day2.tar.aa' }, { name: 'notes.json' }]);
    expect(g.map((x) => [x.name, x.parts.map((p) => p.name)])).toEqual([['day1.tar', ['day1.tar']], ['day2.tar', ['day2.tar.aa', 'day2.tar.ab']]]);
    expect(missingParts([{ name: 'd.tar.ab' }, { name: 'd.tar.ad' }])).toEqual(['aa', 'ac']);
    expect(missingParts([{ name: 'd.tar' }])).toEqual([]);
  });
});

const DAY = 1_797_724_800;
/** A made-up trace in the published form. */
const trace = (points: unknown[][], more: object = {}): RawTrace => ({ icao: 'abc123', r: 'D-TEST', t: 'A320', timestamp: DAY, trace: points as never, ...more });

describe('aircraft traces', () => {
  it('turns feet, knots and flags into rows, and prefers the height over the ellipsoid', () => {
    const { craft, rows, read } = traceRows(
      trace([
        [10, 50, 8, 'ground', 12.5, 90, 0, null, { flight: 'DLH4AB  ' }, 'adsb_icao', null],
        [20, 50.01, 8, 1000, 200, 0, 1, 0, null, 'mlat', 1100],
        [30, 50.02, 8, 2000, 200, 0, 0, 0, null, 'tisb_icao', null],
        [40, 50.03, 8, null, null, null, 2, null, null, 'other'],
        [35, 50, 8, 1, 1, 1, 0],
        [50, 200, 8, 1, 1, 1, 0],
      ]),
    );
    expect(craft).toEqual({ id: 'abc123', registration: 'D-TEST', type: 'A320', desc: undefined });
    expect(read).toBe(6);
    expect(rows.length).toBe(4);
    expect(rows[0]).toMatchObject({ time: DAY + 10, alt: GROUND, track: 90, callsign: 'DLH4AB', source: 'adsb' });
    expect(rows[0].speed).toBeCloseTo(6.43, 2);
    expect(rows[1].alt).toBeCloseTo(1100 * 0.3048, 6);
    expect(rows[1].stale).toBe(true);
    // Only the pressure height is known: the difference seen last is carried on.
    expect(rows[2].alt).toBeCloseTo(2100 * 0.3048, 6);
    expect(rows[3]).toMatchObject({ alt: NO_HEIGHT, leg: true, source: 'other' });
  });

  it('reads packed and plain files and nothing else', async () => {
    const j = trace([[0, 1, 2, 3, 4, 5, 0]]);
    expect((await readTrace(gzipSync(JSON.stringify(j))))?.r).toBe('D-TEST');
    expect((await readTrace(enc(JSON.stringify(j))))?.r).toBe('D-TEST');
    expect(await readTrace(enc('{"a":1}'))).toBeNull();
    expect(await readTrace(enc('nonsense'))).toBeNull();
    expect(isTrace('./traces/48/trace_full_aca848.json')).toBe(true);
    expect(isTrace('./README.txt')).toBe(false);
  });

  it('never reads an owner’s name', () => {
    expect(JSON.stringify(traceRows(trace([[0, 1, 2, 3, 4, 5, 0]], { ownOp: 'SOMEBODY' })))).not.toMatch(/SOMEBODY/);
  });

  it('knows an airline by its callsign, and leaves the rest alone', () => {
    expect(airlineOf('DLH4AB')).toBe('DLH');
    expect(airlineOf('DEABC')).toBe('');
    expect(airlineOf('N9143')).toBe('');
    expect(airlineName('DLH')).toBe('Lufthansa');
    expect(airlineName('XYZ')).toBe('XYZ');
  });
});

const row = (time: number, lat: number, lon: number, alt = 1000, more: Partial<TraceRow> = {}): TraceRow => ({ time: DAY + time, lat, lon, alt, speed: 0, track: 0, stale: false, leg: false, callsign: '', source: 'adsb', ...more });
/** A wavy flight eastwards, a position a second. */
const flight = (n: number, lat = 50, lon = 0) => Array.from({ length: n }, (_, i) => row(i, lat + Math.sin(i / 200) * 0.05, lon + i * 0.003, 3000 + 2000 * Math.sin(i / 500)));

describe('thinning', () => {
  it('keeps every moment of the full path within the stated distance, with far fewer points', () => {
    const rows = flight(5000);
    const p = { t: rows.map((r) => r.time), lat: rows.map((r) => r.lat), lon: rows.map((r) => r.lon), alt: rows.map((r) => r.alt) };
    const keep = new Uint8Array(rows.length);
    thin(p, 0, rows.length - 1, 150, keep);
    const at = [...keep.keys()].filter((i) => keep[i]);
    expect(at.length).toBeLessThan(rows.length / 10);
    let worst = 0;
    for (let k = 0; k + 1 < at.length; k++) {
      for (let i = at[k]; i <= at[k + 1]; i++) {
        const t = (p.t[i] - p.t[at[k]]) / (p.t[at[k + 1]] - p.t[at[k]]);
        const mix = (a: number[]) => a[at[k]] + (a[at[k + 1]] - a[at[k]]) * t;
        worst = Math.max(worst, metresBetween(p.lat[i], p.lon[i], mix(p.lat), mix(p.lon)));
      }
    }
    expect(worst).toBeLessThan(155);
  });
});

function setOf(crafts: Array<{ id: string; type?: string; rows: TraceRow[] }>, tolerance = 50): TrackSet {
  const s = new LegSink(tolerance);
  for (const c of crafts) s.add({ id: c.id, type: c.type }, c.rows);
  return new TrackSet([s.done()], tolerance, true);
}

describe('paths', () => {
  it('cuts flights at a new leg, a new callsign, a long pause and an impossible jump, and keeps gaps as gaps', () => {
    const cut = (rows: TraceRow[]) => setOf([{ id: 'a', rows }]).legs;
    const two = [row(0, 50, 0), row(10, 50.01, 0), row(20, 50.02, 0), row(30, 50.03, 0)];
    expect(cut(two)).toBe(1);
    expect(cut(two.map((r, i) => (i === 2 ? { ...r, leg: true } : r)))).toBe(2);
    expect(cut(two.map((r, i) => ({ ...r, callsign: i < 2 ? 'AAL1' : 'AAL2' })))).toBe(2);
    expect(cut(two.map((r, i) => (i >= 2 ? { ...r, time: r.time + 5 * 3600 } : r)))).toBe(2);
    expect(cut(two.map((r, i) => (i >= 2 ? { ...r, lat: 20 } : r)))).toBe(2);
    const gap = setOf([{ id: 'a', rows: [row(0, 50, 0), row(10, 50.001, 0), row(1210, 50.5, 0), row(1220, 50.501, 0)] }]);
    expect([...gap.gap]).toEqual([0, 0, 1200, 0]);
  });

  it('keeps every moment of rows whose first mover is not the earliest', () => {
    // As a table of ships or animals over days: the first name in it set out two days after the second.
    const late = flight(200).map((r) => ({ ...r, time: r.time + 2 * 86_400 }));
    const s = setOf([{ id: 'late', rows: late }, { id: 'early', rows: flight(400, 10, 10) }]);
    const hours = s.cells(6, EVERY_TRACK, 1800, 'x', { km: 'km', hours: 'h' }, null).columns[1].data.reduce((a, b) => a + b, 0);
    expect(hours).toBeCloseTo((199 + 399) / 3600, 3);
    expect(s.info(1800).from).toBeCloseTo(flight(400, 10, 10)[0].time, 0);
    expect(s.info(1800).to).toBeCloseTo(late[199].time, 0);
  });

  it('gives every cell the path that lies in it: the sum is the whole length, at any size', () => {
    const s = setOf([{ id: 'a', type: 'A320', rows: flight(4000) }, { id: 'b', type: 'B738', rows: flight(2000, -30, 100) }]);
    let whole = 0;
    for (let l = 0; l < s.legs; l++) for (let i = s.starts[l]; i < s.starts[l + 1] - 1; i++) whole += metresBetween(s.lat[i] / 1e7, s.lon[i] / 1e7, s.lat[i + 1] / 1e7, s.lon[i + 1] / 1e7) / 1000;
    for (const order of [4, 7, 9]) {
      const p = s.cells(order, EVERY_TRACK, 1800, 'x', { km: 'km', hours: 'h' }, null);
      expect(p.columns[0].data.reduce((a, b) => a + b, 0)).toBeCloseTo(whole, 3);
      expect(p.columns[1].data.reduce((a, b) => a + b, 0)).toBeCloseTo((3999 + 1999) / 3600, 0);
    }
    const one = s.cells(7, { ...EVERY_TRACK, types: ['B738'] }, 1800, 'x', { km: 'km', hours: 'h' }, null);
    expect([...one.lat].every((x) => x < 0)).toBe(true);
    const low = s.cells(7, { ...EVERY_TRACK, alt: [0, 2000] }, 1800, 'x', { km: 'km', hours: 'h' }, null);
    const high = s.cells(7, { ...EVERY_TRACK, alt: [2000, 99_000] }, 1800, 'x', { km: 'km', hours: 'h' }, null);
    expect(low.columns[0].data.reduce((a, b) => a + b, 0) + high.columns[0].data.reduce((a, b) => a + b, 0)).toBeCloseTo(whole, 3);
  });

  it('goes over the date line and the pole the short way, and leaves long gaps open', () => {
    const s = setOf([{ id: 'a', rows: [row(0, 80, 179), row(600, 80, -179)] }, { id: 'b', rows: [row(0, 88, 0), row(3000, 88, 180)] }]);
    const p = s.cells(6, EVERY_TRACK, 5000, 'x', { km: 'km', hours: 'h' }, null);
    expect(p.columns[0].data.reduce((a, b) => a + b, 0)).toBeCloseTo((metresBetween(80, 179, 80, -179) + metresBetween(88, 0, 88, 180)) / 1000, 3);
    expect([...p.lat].every((x) => x > 78e7)).toBe(true);
    expect(s.cells(6, EVERY_TRACK, 1000, 'x', { km: 'km', hours: 'h' }, null).columns[0].data.reduce((a, b) => a + b, 0)).toBeCloseTo(metresBetween(80, 179, 80, -179) / 1000, 3);
  });

  it('filters by airline, start of the callsign, hour (also through midnight), ground and source', () => {
    const s = new LegSink(50);
    s.add({ id: 'aa', registration: 'D-AAAA' }, [row(3600, 50, 0, 1000, { callsign: 'DLH1' }), row(3700, 50.1, 0, 1000, { callsign: 'DLH1' })]);
    s.add({ id: 'bb', registration: 'G-BBBB' }, [row(80_000, 50, 0, GROUND, { callsign: 'BAW2', source: 'mlat' }), row(80_100, 50.01, 0, GROUND, { callsign: 'BAW2', source: 'mlat' })]);
    const t = new TrackSet([s.done()], 50, true);
    const km = (f: object) => t.cells(6, { ...EVERY_TRACK, ...f }, 1800, 'x', { km: 'km', hours: 'h' }, null).columns[0].data.reduce((a, b) => a + b, 0);
    expect(km({ airlines: ['DLH'] })).toBeGreaterThan(11);
    expect(km({ airlines: ['BAW'] })).toBeLessThan(1.2);
    expect(km({ text: 'g-b' })).toBeLessThan(1.2);
    expect(km({ hours: [22, 2] })).toBeCloseTo(km({}), 6);
    expect(km({ hours: [23, 2] })).toBeCloseTo(km({ airlines: ['DLH'] }), 6);
    expect(km({ ground: false })).toBeCloseTo(km({ airlines: ['DLH'] }), 6);
    expect(km({ sources: ['mlat'] })).toBeCloseTo(km({ airlines: ['BAW'] }), 6);
    const i = t.info(1800);
    expect(i.airlines).toEqual([{ key: 'BAW', legs: 1 }, { key: 'DLH', legs: 1 }]);
    expect(i.byHour[1]).toBeCloseTo(km({ airlines: ['DLH'] }), 6);
    expect(i.byHeight.reduce((a, b) => a + b, 0)).toBeCloseTo(km({}), 6);
  });

  it('is laid out for the GPU without losing a piece, at any level', () => {
    const s = setOf([{ id: 'a', rows: flight(6000) }, { id: 'b', rows: [row(0, 10, 170), row(9000, 30, -120)] }]);
    for (const level of [0, 1, 2]) {
      const l = s.level(level);
      const u = new Uint32Array(l.points);
      const f = new Float32Array(l.points);
      let km = 0;
      const legs = new Set<number>();
      for (const g of l.groups) {
        for (let i = g.first; i < g.first + g.count; i++) {
          const o = (i * POINT_BYTES) / 4;
          if (u[o + 5] >= LAST) continue;
          legs.add(u[o + 5]);
          expect(u[o + 11] % LAST).toBe(u[o + 5]);
          expect(u[o + 10]).toBeGreaterThanOrEqual(u[o + 4]);
          km += Math.hypot(f[o + 6] - f[o], f[o + 7] - f[o + 1], f[o + 8] - f[o + 2]) / 1000;
          expect(Math.hypot(f[o], f[o + 1], f[o + 2])).toBeLessThanOrEqual(g.reach);
        }
        expect(u[((g.first + g.count - 1) * POINT_BYTES) / 4 + 5]).toBeGreaterThanOrEqual(LAST);
      }
      const whole = s.cells(5, EVERY_TRACK, 65_535, 'x', { km: 'km', hours: 'h' }, null).columns[0].data.reduce((a, b) => a + b, 0);
      expect(legs.size).toBe(2);
      expect(Math.abs(km / whole - 1)).toBeLessThan(0.01);
    }
  });

  it('gives the replay the pieces of its moment', () => {
    const s = setOf([{ id: 'a', rows: flight(4000) }, { id: 'b', rows: flight(100, 10, 10).map((r) => ({ ...r, time: r.time + 50_000 })) }]);
    const m = s.moving(DAY + 1000, DAY + 1010);
    const u = new Uint32Array(m.pieces);
    expect(m.count).toBeGreaterThan(0);
    for (let i = 0; i < m.count; i++) {
      expect(u[i * 16 + 13]).toBeLessThan(10_100);
      expect(u[i * 16 + 13] + (u[i * 16 + 14] >>> 12)).toBeGreaterThanOrEqual(10_000);
      expect(u[i * 16 + 14] & 4095).toBe(0);
      expect(u[i * 16 + 15]).toBe(0);
    }
    expect(s.moving(DAY + 20_000, DAY + 20_010).count).toBe(0);
  });
});
