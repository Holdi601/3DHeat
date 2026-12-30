import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stepAt } from '../charts/draw';
import { dateText, dateTicks } from '../charts/format';
import { chartOf, chartsFor, latBand, pathCount, peekOf, pickedMarks, pickIn, pickPaths, stepRange, yearsChart } from './chartList';
import { ChartCounter, stepsOf, type ChartCount, type ChartId } from './charts';
import { GlobeData, NO_FILTER, type AreaFilter, type ValueFilter } from './data';
import { DataHost, type Asset, type PlacesMeta } from './dataHost';
import { areaFilter, NO_CHARTS, useGlobeLayers } from './layerStore';
import { E7, PlaceSink, readTable } from './places';
import type { RegionSet } from './regions';
import { LegSink, NO_HEIGHT, type TraceRow } from './traces';
import { EVERY_TRACK, TrackSet } from './tracks';

const asset = async (a: Asset): Promise<ArrayBuffer> => {
  const b = readFileSync(new URL(`../assets/globe/${a}.bin`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
};
const rnd = (seed: number) => {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
};
const sq = (x0: number, y0: number, x1: number, y1: number) => Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1]);
const lands: RegionSet = {
  source: 'test',
  regions: [
    { id: 'WST', name: 'West', at: [5, 5] },
    { id: 'EST', name: 'East', at: [15, 5] },
  ],
  shapes: [[[sq(0, 0, 10, 10)]], [[sq(10, 0, 20, 10)]]],
};
const N = 6000;

/** Rows with a number, words, a time and a height, all made up. */
function rows() {
  const r = rnd(7);
  const s = new PlaceSink(['people', 'speed']);
  const side = new Int32Array(N);
  const time = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const people = Math.floor(r() * 50);
    // A few very fast ones, far above all others.
    const speed = i % 500 === 0 ? 9000 + r() * 1000 : i % 9 === 0 ? NaN : r() * 100;
    side[i] = Math.floor(r() * 4) - 1;
    time[i] = 1.7e9 + r() * 7200;
    s.add(r() * 12 - 1, r() * 22 - 1, r() * 5000, (c) => (c === 0 ? people : speed));
  }
  const p = s.done('made up');
  p.categories = [{ name: 'Side', labels: ['blue', 'red', 'green'], of: side, is: 'team' }];
  p.time = time;
  const d = new GlobeData();
  d.setRegions('countries', lands);
  d.setPlaces(p);
  return d;
}

/** Whether a row passes one part of a filter, straight from what the part says. */
function passes(d: GlobeData, i: number, f: AreaFilter, but: ChartId | null): boolean {
  const p = d.places!;
  const la = p.lat[i] / E7;
  // Which country a row is in is tested with the regions; a place just off a coast counts to it.
  if (but !== 'region' && f.regions.length && !f.regions.includes(['', 'WST', 'EST'][d.member('countries')![i] + 1])) return false;
  if (but !== 'lat' && f.lat && (la < f.lat[0] || la > f.lat[1])) return false;
  return (f.values ?? []).every((v) => {
    if (v.id === but) return true;
    if ('of' in v) return v.of.includes(p.categories![Number(v.id.slice(1))].of[i]);
    const x = d.numbers(v.id)![i];
    return x >= v.lo && x < v.hi;
  });
}

const ALL: ChartId[] = ['region', 'lat', 'c0', 'time', 'alt', 'n0', 'n1'];
const sums = (c: ChartCount) => c.tallies.reduce((a, t) => a + t.rows, 0) + (c.kind === 'bars' ? c.rest.rows : 0);

describe('the charts of the rows', () => {
  const filters: AreaFilter[] = [
    NO_FILTER,
    { ...NO_FILTER, values: [{ id: 'c0', of: [1] }] },
    { ...NO_FILTER, regions: ['WST'], values: [{ id: 'n1', lo: 20, hi: 60 }, { id: 'time', lo: 1.7e9 + 600, hi: 1.7e9 + 4000 }] },
    { ...NO_FILTER, lat: [2, 5], values: [{ id: 'c0', of: [0, 2] }, { id: 'alt', lo: -Infinity, hi: 1000 }] },
    { ...NO_FILTER, values: [{ id: 'n1', lo: 100, hi: Infinity }] },
  ];

  it('count what every other pick leaves, never their own', () => {
    const d = rows();
    const charts = new ChartCounter(d);
    for (const f of [...filters, filters[1], NO_FILTER]) {
      d.setFilter(f);
      let kept = 0;
      for (let i = 0; i < N; i++) if (passes(d, i, f, null)) kept++;
      expect(d.total(0).rows).toBe(kept);
      const all = charts.count({ want: ALL.map((id) => ({ id })), column: 0, by: 'sum', set: 'countries', only: null });
      expect(all.map((c) => c.id)).toEqual(ALL);
      for (const c of all) {
        let want = 0;
        let sum = 0;
        for (let i = 0; i < N; i++) {
          if (!passes(d, i, f, c.id)) continue;
          const has = c.id === 'region' ? d.member('countries')![i] >= 0 : c.id === 'c0' ? d.places!.categories![0].of[i] >= 0 : c.id === 'lat' || !Number.isNaN(d.numbers(c.id)![i]);
          if (!has) continue;
          want++;
          sum += d.places!.columns[0].data[i];
        }
        expect(sums(c), `${c.id} ${JSON.stringify(f)}`).toBe(want);
        expect(c.tallies.reduce((a, t) => a + t.sum, 0)).toBe(sum);
      }
    }
  });

  it('keep exactly the rows of the bar or range that was picked', () => {
    const d = rows();
    const charts = new ChartCounter(d);
    d.setFilter({ ...NO_FILTER, lat: [1, 9] });
    for (const id of ['c0', 'time', 'alt', 'n0', 'n1'] as const) {
      const ask = () => charts.count({ want: [{ id }], column: -1, by: 'count', set: 'countries', only: null })[0];
      const c = ask();
      const last = c.tallies.length - 1;
      for (const [a, b] of c.kind === 'bars' ? [[0, 0], [1, 1]] : [[0, 0], [3, 9], [last, last], [last, 5], [0, last]]) {
        const values = pickIn(c, [], a, b);
        d.setFilter({ ...NO_FILTER, lat: [1, 9], values });
        const want = c.tallies.slice(Math.min(a, b), Math.max(a, b) + 1).reduce((n, t) => n + t.rows, 0);
        expect(d.total(0).rows, `${id} ${a} ${b}`).toBe(want);
        // Its own chart stays as it was, and says what is picked.
        expect(ask()).toEqual(c);
        const on = pickedMarks(c, { ...NO_FILTER, values })!;
        expect(c.tallies.map((_, g) => on(g))).toEqual(c.tallies.map((_, g) => g >= Math.min(a, b) && g <= Math.max(a, b)));
        // Picked again, it is let go.
        expect(pickIn(c, values, a, b)).toEqual([]);
        d.setFilter({ ...NO_FILTER, lat: [1, 9] });
      }
    }
  });

  it('add words up one by one, and leave other charts’ picks alone', () => {
    const c: ChartCount = { id: 'c0', kind: 'bars', index: [2, 0], keys: ['green', 'blue'], tallies: [], rest: { rows: 0, valued: 0, sum: 0, min: 0, max: 0 }, others: 0 };
    const other: ValueFilter = { id: 'n0', lo: 1, hi: 2 };
    const one = pickIn(c, [other], 0);
    expect(one).toEqual([other, { id: 'c0', of: [2] }]);
    const two = pickIn(c, one, 1);
    expect(two).toEqual([other, { id: 'c0', of: [2, 0] }]);
    expect(pickIn(c, pickIn(c, two, 0), 1)).toEqual([other]);
    expect(peekOf(c, 1)).toEqual({ id: 'c0', of: [0] });
  });

  it('do not let a few far values flatten the rest, and say that the last bar holds them', () => {
    const d = rows();
    const c = new ChartCounter(d).count({ want: [{ id: 'n1' }], column: -1, by: 'count', set: 'countries', only: null })[0];
    if (c.kind !== 'steps') throw new Error();
    expect(c.hi).toBeLessThan(101);
    expect(c.above).toBe(true);
    expect(c.below).toBe(false);
    expect(stepRange(c, 47, 47)[1]).toBe(Infinity);
    expect(stepsOf(Float64Array.from([2000, 2001, 2001, 2005]))).toEqual({ lo: 2000, hi: 2006, n: 6, below: false, above: false });
    expect(stepsOf(Float64Array.from([NaN]))).toBeNull();
  });

  it('show only the picked column’s or unit’s rows', () => {
    const d = rows();
    const charts = new ChartCounter(d);
    const count = (only: Parameters<ChartCounter['count']>[0]['only']) => charts.count({ want: [{ id: 'c0' }, { id: 'time' }], column: 0, by: 'sum', set: 'countries', only });
    const cells = d.cells(6);
    const n = new Uint32Array(cells.length);
    d.cellValues(6, { kind: 'count', column: 0 }, false, n);
    let seen = 0;
    cells.forEach((key, i) => {
      const [, time] = count({ order: 6, key });
      expect(sums(time)).toBe(n[i]);
      seen += n[i];
    });
    expect(seen).toBe(N);
    const red = d.places!.categories![0].of.reduce((a, x) => a + (x === 1 ? 1 : 0), 0);
    expect(sums(count({ category: 0, value: 1 })[1])).toBe(red);
  });

  it('keep the bars where they are when asked to', () => {
    const d = rows();
    const charts = new ChartCounter(d);
    d.setFilter({ ...NO_FILTER, values: [{ id: 'time', lo: 0, hi: 1.7e9 + 60 }] });
    const c = charts.count({ want: [{ id: 'c0', keep: [2, 1] }], column: -1, by: 'count', set: 'countries', only: null })[0];
    expect(c.kind === 'bars' && [c.index, c.others]).toEqual([[2, 1], 1]);
  });
});

describe('which charts there are', () => {
  const meta = async (text: string) => {
    const host = new DataHost(asset);
    const m = (await host.on.file({ file: new File([text], 'x.csv'), lang: 'en' })) as PlacesMeta;
    return { host, m };
  };
  const line = (i: number) => `${10 + (i % 7)},${20 + (i % 11)},${i % 3 ? 'fishing' : 'cargo'},boat ${i % 5},2026-01-0${1 + (i % 3)} 10:0${i % 10}:00,${(i * 37) % 100},row ${i}`;
  const table = `lat,lon,kind,ship_name,time,knots,note\n${Array.from({ length: 300 }, (_, i) => line(i)).join('\n')}`;

  it('reads words and moments of a table, and leaves out what every row has its own of', async () => {
    const { m } = await meta(table);
    expect(m.kind).toBe('places');
    expect(m.categories.map((c) => [c.name, c.labels.length, c.is])).toEqual([['kind', 2, undefined], ['ship_name', 5, 'who']]);
    expect(m.time).toEqual([Date.UTC(2026, 0, 1, 10, 0) / 1000, Date.UTC(2026, 0, 3, 10, 9) / 1000]);
    expect(chartsFor({ data: m, tracks: null, table: null, values: false })).toEqual({ all: ['region', 'time', 'c0', 'n0', 'c1', 'lat'], first: ['region', 'time', 'c0', 'n0', 'c1', 'lat'] });
  });

  it('a year is a number, not a moment', async () => {
    const t = await readTable([`lat,lon,date,n\n${Array.from({ length: 30 }, (_, i) => `1,${i},${1990 + i},${i}`).join('\n')}`], 'y');
    expect(t.kind === 'places' && t.places.time).toBeUndefined();
  });

  it('GeoJSON points have words and moments too', async () => {
    const f = Array.from({ length: 12 }, (_, i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [i, 5] }, properties: { type: i % 2 ? 'a' : 'b', time: `2026-01-01T00:${10 + i}:00Z`, n: i } }));
    const t = await readTable([JSON.stringify({ type: 'FeatureCollection', features: f })], 'g');
    if (t.kind !== 'places') throw new Error(t.kind);
    expect(t.places.categories?.[0]).toMatchObject({ name: 'type', labels: ['b', 'a'] });
    expect([...t.places.categories![0].of]).toEqual([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
    expect(t.places.time![1] - t.places.time![0]).toBe(60);
  });

  it('spots and paths follow the filter', async () => {
    const { host, m } = await meta(table);
    expect(host.on.spots({})).toBeNull();
    const cargo = m.categories[0].labels.indexOf('cargo');
    await host.on.filter({ filter: { ...NO_FILTER, values: [{ id: 'c0', of: [cargo] }] }, column: -1 });
    const w = (await host.on.spots({}))!;
    expect(w.length).toBe(m.heat!.count);
    expect(w.reduce((a, b) => a + b, 0)).toBe(100);
    expect(m.heat!.weight.reduce((a, b) => a + b, 0)).toBe(300);

    const boat = m.categories[1].labels.indexOf('boat 3');
    await host.on.filter({ filter: { ...NO_FILTER, values: [{ id: 'c1', of: [boat] }, { id: 'time', lo: 0, hi: 1 }] }, column: -1 });
    const mask = (await host.on.trackMask({ filter: EVERY_TRACK }))!;
    // Boat 3's ways stay whatever the time says: the time cuts the ways themselves.
    for (let l = 0; l < mask.length; l++) expect(mask[l], host.tracks!.labels[l]).toBe(host.tracks!.labels[l] === 'boat 3' ? 1 : 0);
    const who = (await host.on.whoKept({ category: 1 }))!;
    expect([...who]).toEqual(m.categories[1].labels.map((x) => (x === 'boat 3' ? 1 : 0)));
    await host.on.filter({ filter: NO_FILTER, column: -1 });
    expect(await host.on.whoKept({ category: 1 })).toBeNull();
    expect((await host.on.trackMask({ filter: EVERY_TRACK }))!.every((x) => x === 1)).toBe(true);
  });
});

describe('the charts of the paths', () => {
  const flight = (id: string, type: string, call: string, hour: number, lat: number, alt: number) => {
    const rows: TraceRow[] = [];
    for (let i = 0; i <= 60; i++) rows.push({ time: 1.7e9 - (1.7e9 % 86_400) + hour * 3600 + i * 30, lat, lon: i * 0.1, alt, speed: NaN, track: NaN, stale: false, leg: false, callsign: call, source: 'adsb' as TraceRow['source'] });
    return { craft: { id, type }, rows };
  };
  const sink = new LegSink(10, true);
  for (const f of [flight('a', 'A320', 'DLH1', 3, 1, 9500), flight('b', 'B738', 'DLH2', 3, 2, 2500), flight('c', 'A320', 'BAW3', 15, 3, 9500)]) sink.add(f.craft, f.rows);
  const t = new TrackSet([sink.done()], 10, true);
  const of = (c: ReturnType<TrackSet['counts']>) => ({ legs: c.legs, types: Object.fromEntries(c.types.map((x) => [x.key, x.legs])), airlines: Object.fromEntries(c.airlines.map((x) => [x.key, x.legs])) });

  it('leave their own pick out and follow the others', () => {
    expect(of(t.counts(EVERY_TRACK, 1800, null))).toEqual({ legs: 3, types: { A320: 2, B738: 1 }, airlines: { DLH: 2, BAW: 1 } });
    expect(of(t.counts({ ...EVERY_TRACK, types: ['A320'] }, 1800, null))).toEqual({ legs: 2, types: { A320: 2, B738: 1 }, airlines: { DLH: 1, BAW: 1 } });
    const c = t.counts({ ...EVERY_TRACK, types: ['A320'], hours: [0, 12] }, 1800, null);
    expect(of(c)).toEqual({ legs: 1, types: { A320: 1, B738: 1 }, airlines: { DLH: 1 } });
    // The hours keep the evening flight, the heights do not.
    expect(c.byHour[3]).toBeGreaterThan(600);
    expect(c.byHour[15]).toBeGreaterThan(600);
    expect(c.byHeight[2]).toBe(0);
    expect(c.byHeight[9]).toBeCloseTo(c.byHour[3], 0);
  });

  it('keep to an area, by how much of each way lies in it', () => {
    const whole = t.counts(EVERY_TRACK, 1800, null).byHour.reduce((a, b) => a + b, 0);
    const half = t.counts(EVERY_TRACK, 1800, (_, lon) => lon < 3).byHour.reduce((a, b) => a + b, 0);
    expect(half / whole).toBeCloseTo(0.5, 2);
    expect(of(t.counts(EVERY_TRACK, 1800, (lat) => lat > 2.5))).toEqual({ legs: 1, types: { A320: 1 }, airlines: { BAW: 1 } });
    expect(NO_HEIGHT).toBeLessThan(0);
  });

  it('pick what the paths’ own filter understands', () => {
    const n = t.counts(EVERY_TRACK, 1800, null);
    const types = pathCount('pathType', n);
    expect(pickPaths('pathType', types, EVERY_TRACK, 0)).toEqual({ types: ['A320'] });
    expect(pickPaths('pathType', types, { ...EVERY_TRACK, types: ['A320'] }, 0)).toEqual({ types: [] });
    const hours = pathCount('pathHour', n);
    expect(pickPaths('pathHour', hours, EVERY_TRACK, 3, 5)).toEqual({ hours: [3, 6] });
    expect(pickPaths('pathHour', hours, { ...EVERY_TRACK, hours: [3, 6] }, 5, 3)).toEqual({ hours: null });
    const high = pathCount('pathHeight', n);
    expect(high.tallies.length).toBe(10);
    expect(pickPaths('pathHeight', high, EVERY_TRACK, 9)).toEqual({ alt: [9000, 1e6] });
    expect(pickPaths('pathHeight', high, EVERY_TRACK, 0, 2)).toEqual({ alt: [-1000, 3000] });
  });
});

describe('a chart to draw', () => {
  it('has a mark for every number, each with what it stands for', () => {
    const d = rows();
    const [region, time] = new ChartCounter(d).count({ want: [{ id: 'region' }, { id: 'time' }], column: 0, by: 'sum', set: 'countries', only: null });
    const words = { value: 'people', axis: 'Time', name: (c: { keys: string[] }, i: number) => c.keys[i].toLowerCase() };
    const bars = chartOf(region, { measure: 'sum', whole: null, date: true }, words);
    expect(bars.kind).toBe('bar');
    expect(bars.groups.map((g) => g.label).sort()).toEqual(['est', 'wst']);
    expect(bars.groups.every((g) => g.filter)).toBe(true);
    const line = chartOf(time, { measure: 'sum', whole: null, date: true }, words);
    expect(line.kind).toBe('histogram');
    expect(line.axis).toMatchObject({ time: true, date: true });
    expect(line.values[0].length).toBe(48);
    // Without a unit only shares are said.
    const share = chartOf(region, { measure: 'sum', whole: 2 * region.tallies[0].sum, date: false }, words);
    expect(share.format).toBe('pct');
    expect(share.values[0][0]).toBe(0.5);
  });

  it('draws a table’s countries over its years', () => {
    const c = yearsChart({ kind: 'regions', name: 't', set: 'countries', columns: ['gdp'], times: ['2000', '2001'], rows: [{ region: 'A', time: 0, values: [1] }, { region: 'A', time: 1, values: [2] }, { region: 'B', time: 1, values: [5] }], unknown: [] }, 0, [{ id: 'A', name: 'a' }, { id: 'B', name: 'b' }], { value: 'gdp', axis: 'years' });
    expect(c.values).toEqual([[1, 2], [NaN, 5]]);
    expect(c.groups.map((g) => g.label)).toEqual(['2000', '2001']);
  });

  it('finds the step under the pointer anywhere above or beside the bars', () => {
    const hits = [0, 1, 2].map((g) => ({ s: 0, g, x: 10 + g * 20, y: 5, w: 20, h: 50 }));
    expect([0, 11, 29.9, 31, 55, 400].map((x) => stepAt(hits, x))).toEqual([0, 0, 0, 1, 2, 2]);
    expect(stepAt([], 3)).toBe(-1);
  });

  it('puts dates on an axis where people expect them', () => {
    const day = Date.UTC(2026, 0, 1) / 1000;
    expect(dateTicks(day + 100, day + 86_400, 4).map((x) => dateText(x, 80_000))).toEqual(['06:00', '12:00', '18:00', '00:00']);
    expect(dateTicks(day, day + 3 * 365 * 86_400, 4).map((x) => dateText(x, 3 * 365 * 86_400))).toEqual(['2026-01', '2027-01', '2028-01']);
    expect(dateTicks(day, day + 100, 4)).toHaveLength(4);
  });
});

describe('what the map keeps', () => {
  it('is the picks of the map and the charts together, and for a moment what is pointed at', () => {
    const s = { ...useGlobeLayers.getState(), picked: ['AT'], lat: [40, 50] as [number, number], charts: { ...NO_CHARTS, filters: [{ id: 'n0', lo: 1, hi: 2 }, { id: 'c1', of: [3] }] as ValueFilter[] } };
    expect(areaFilter(s)).toMatchObject({ regions: ['AT'], lat: [40, 50], values: s.charts.filters });
    const peek = (p: typeof s.charts.peek) => areaFilter({ ...s, charts: { ...s.charts, peek: p } });
    expect(peek({ id: 'region', region: 'DE' })).toMatchObject({ regions: ['DE'], lat: [40, 50] });
    expect(peek({ id: 'lat', lat: [0, 1] })).toMatchObject({ regions: ['AT'], lat: [0, 1] });
    expect(peek({ id: 'c1', of: [5] }).values).toEqual([{ id: 'n0', lo: 1, hi: 2 }, { id: 'c1', of: [5] }]);
    expect(areaFilter({ ...s, charts: NO_CHARTS }).values).toBeUndefined();
    expect(latBand(-Infinity, 12)).toEqual([-90, 12]);
  });
});
