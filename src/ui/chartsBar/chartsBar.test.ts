import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { markFew } from '../../charts/format';
import type { ChartData } from '../../charts/types';
import { drawnFilters, useLit } from '../../state/litStore';
import { MANY_SESSIONS, type Dataset } from '../../state/types';
import { arrivals, firstThere, startsOf } from '../../tactics/movemap/firstThere';
import { parseMoveMap } from '../../tactics/movemap/format';
import { barSigns, starters } from '../../volumes/signs/bar';
import { ALL, allVolume, makeSign, parseSign } from '../../volumes/signs/sign';
import { liveSigns, useSignStore } from '../../volumes/signs/store';
import { compileVolume, compiledContains } from '../../volumes/volume';
import { clearOf, keptIn } from '../signs/VolumeSigns';
import { filterOf } from '../signs/markFilter';
import type { Unit } from '../replay/units';
import { aliveChart } from './alive';
import { focusOf } from './link';

type Attribute = Dataset['attrs'][number];
const cat = (name: string, categories: string[], data: number[]) => ({ name, kind: 'category', categories, data: Uint32Array.from(data), min: 0, max: categories.length - 1 }) as unknown as Attribute;
const num = (name: string, data: number[]) => ({ name, kind: 'number', data: Float32Array.from(data), min: Math.min(...data), max: Math.max(...data) }) as unknown as Attribute;

function data(attrs: Attribute[]): Dataset {
  return {
    count: 4,
    px: Float32Array.of(0, 1, 2, 3),
    py: new Float32Array(4),
    pz: Float32Array.of(5, 5, 5, 9),
    time: Float32Array.of(0, 10, 20, 30),
    timeRange: [0, 30],
    bounds: { minX: 0, minY: 0, minZ: 5, maxX: 3, maxY: 0, maxZ: 9 },
    teamId: Uint16Array.of(0, 0, 1, 1),
    teamLabels: ['Blue', 'Red'],
    personId: Uint32Array.of(0, 1, 2, 2),
    personLabels: ['a', 'b', 'c'],
    sessionLabels: [],
    attrs,
  } as unknown as Dataset;
}
const EVENTS = cat('Event type', ['position', 'kill', 'death'], [0, 1, 1, 2]);

describe('the charts the bar starts with', () => {
  it('count knock-outs by class, over the match and by distance, where the data has them', () => {
    const s = starters(data([EVENTS, cat('weapon', ['rifle', 'smg'], [0, 0, 1, 1]), num('distance', [1, 5, 9, 4])]));
    expect(s.map((x) => x.id)).toEqual(['bar:byClass', 'bar:overTime', 'bar:distance']);
    expect(s[0].spec.group).toBe('col:weapon');
    for (const x of s) expect(x.spec.filter).toEqual({ column: 'Event type', values: ['kill'] });
  });
  it('say moments, not knock-outs, where the data has no events, and make no distance up', () => {
    const s = starters(data([num('distance', [1, 5, 9, 4])]));
    expect(s.map((x) => x.id)).toEqual(['bar:rowsByClass', 'bar:rowsOverTime']);
    expect(s.every((x) => !x.spec.filter)).toBe(true);
  });
  it('take the vehicle class before the weapon', () => {
    const s = starters(data([cat('weapon', ['a', 'b'], [0, 1, 0, 1]), cat('Vehicle class', ['tank', 'spaa'], [0, 1, 0, 1])]));
    expect(s[0].spec.group).toBe('col:Vehicle class');
  });
  it('go when taken out, and leave room for the ones put there', () => {
    const ds = data([EVENTS]);
    const mine = makeSign(ALL, {}, 0, { bar: true });
    const lost = makeSign('gone', {}, 0, { bar: true });
    const world = makeSign(ALL, {}, 0);
    expect(barSigns(ds, [mine, lost, world], [], ['bar:byClass', 'bar:overTime'])).toEqual([mine]);
    expect(barSigns(null, [mine], [], [])).toEqual([]);
  });
});

describe('a chart of everything', () => {
  it('has every row in its volume, those at the edge too, and on a flat map', () => {
    const ds = data([]);
    const c = compileVolume(allVolume(ds.bounds));
    for (let i = 0; i < ds.count; i++) expect(compiledContains(c, ds.px[i], ds.py[i], ds.pz[i])).toBe(true);
  });
  it('keeps where it stands through a file', () => {
    const s = makeSign(ALL, {}, 0, { at: [1, 2, 3] });
    expect(parseSign(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(parseSign({ ...s, at: ['x'], bar: 1 })).not.toHaveProperty('at');
  });
  it('is in the world only when it is not in the bar', () => {
    const [a, b] = [makeSign(ALL, {}, 0), makeSign(ALL, {}, 0, { bar: true })];
    expect(liveSigns([a, b], [])).toEqual([a]);
  });
});

describe('signs in the world', () => {
  it('open one at a time; a chart in the bar has no part in it', () => {
    const [a, b, c] = [makeSign('v', {}, 0), makeSign('v', {}, 1, { collapsed: true }), makeSign('v', {}, 2, { bar: true })];
    useSignStore.setState({ signs: [a, b, c] });
    useSignStore.getState().fold(b.id, false);
    expect(useSignStore.getState().signs.map((s) => s.collapsed)).toEqual([true, false, false]);
    useSignStore.getState().fold(b.id, true);
    expect(useSignStore.getState().signs.map((s) => s.collapsed)).toEqual([true, true, false]);
  });
  it('have plates that never cover each other', () => {
    const placed: number[] = [];
    const ys = [0, 1, 2, 3].map(() => clearOf(placed, 100, 50, 120));
    ys.sort((p, q) => p - q);
    for (let k = 1; k < ys.length; k++) expect(ys[k] - ys[k - 1]).toBeGreaterThanOrEqual(24);
    expect(clearOf(placed, 400, 50, 120)).toBe(50);
  });
});

describe('what a mark lights', () => {
  beforeEach(() => useLit.setState({ lit: null }));
  const light = (filter: NonNullable<ReturnType<typeof filterOf>>) => useLit.setState({ lit: { filter, label: '', from: 'x' } });
  it('is one filter more for the picture, the same list while nothing changes', () => {
    const own = [{ kind: 'range' as const, column: 'd', min: 0, max: 5 }];
    expect(drawnFilters(own)).toBe(own);
    light(filterOf({ kind: 'category', column: 'w', index: 2 })!);
    const out = drawnFilters(own);
    expect(out).toEqual([own[0], { kind: 'categories', column: 'w', allowed: [2] }]);
    expect(drawnFilters(own)).toBe(out);
  });
  it('narrows a filter of the same kind instead of taking its place', () => {
    light({ kind: 'range', column: 'd', min: 3, max: 9 });
    expect(drawnFilters([{ kind: 'range', column: 'd', min: 0, max: 5 }])).toEqual([{ kind: 'range', column: 'd', min: 3, max: 5 }]);
    light({ kind: 'teams', allowed: [1] });
    expect(drawnFilters([{ kind: 'teams', allowed: [0, 1] }])).toEqual([{ kind: 'teams', allowed: [1] }]);
  });
  it('is nothing for a match or a slice of time, which are no filters', () => {
    expect(filterOf({ kind: 'time', lo: 0, hi: 1, match: true })).toBeNull();
    expect(filterOf({ kind: 'session', index: 0 })).toBeNull();
  });
});

describe('what is picked in the view', () => {
  const ds = data([cat('weapon', ['rifle', 'smg'], [0, 0, 1, 1])]);
  const chart = (groups: ChartData['groups'], series: ChartData['series']): ChartData => ({ kind: 'bar', groups, series, values: [], format: 'int', valueLabel: '', rows: 0 });
  const weapons = [0, 1].map((index) => ({ key: `${index}`, label: '', filter: { kind: 'category' as const, column: 'weapon', index } }));
  const teams = [0, 1].map((index) => ({ key: `${index}`, label: '', filter: { kind: 'team' as const, index } }));
  it('keeps the marks bright that have it', () => {
    const f = focusOf(chart(weapons, teams), ds, 2)!;
    expect([f(0, 0), f(0, 1), f(1, 0), f(1, 1)]).toEqual([false, false, false, true]);
  });
  it('dims nothing in a chart it is not in, or that says nothing of one moment', () => {
    expect(focusOf(chart([weapons[0]], [{ key: 'a', label: '' }]), ds, 2)).toBeNull();
    expect(focusOf(chart([{ key: 'a', label: '' }], [{ key: 'b', label: '' }]), ds, 2)).toBeNull();
    expect(focusOf(chart(weapons, teams), ds, -1)).toBeNull();
  });
});

describe('values that rest on few moments', () => {
  const d = (): ChartData => ({ kind: 'bar', groups: [{ key: 'a', label: '' }, { key: 'b', label: '' }, { key: 'c', label: '' }], series: [{ key: 's', label: '' }], values: [[1, 2, NaN]], counts: [[29, 30, 0]], format: 'dec', valueLabel: '', rows: 59 });
  it('are marked, a mean and a rate, never a count', () => {
    expect(markFew(d(), 'mean').low).toEqual([[true, false, false]]);
    expect(markFew(d(), 'kd').minN).toBe(30);
    expect(markFew(d(), 'count').low).toBeUndefined();
  });
});

describe('still alive', () => {
  const unit = (team: number, person: number, extra: Partial<Unit> = {}): Unit => ({ key: `${person}`, name: '', vehicle: '', vehicles: [''], kind: 'player', team, persons: [person], spans: [[0, 30]], ...extra });
  const deaths = { start: Int32Array.of(0, 0, 1, 1, 1), from: Float64Array.of(15), to: Float64Array.of(Infinity), any: true };
  it('counts each side down as its units are knocked out; a missile is none', () => {
    const c = aliveChart(data([]), [unit(0, 0), unit(0, 1), unit(1, 2), unit(1, 3, { kind: 'weapon' })], deaths, -1)!;
    expect(c.values.map((v) => [v[0], v.at(-1)])).toEqual([[2, 1], [1, 1]]);
    expect(c.axis).toMatchObject({ lo: 0, hi: 30, time: true });
  });
  it('is no chart where nobody dies, or over several matches at once', () => {
    expect(aliveChart(data([]), [unit(0, 0), unit(1, 2)], { ...deaths, any: false }, -1)).toBeNull();
    expect(aliveChart({ ...data([]), sessionLabels: ['a', 'b'] } as Dataset, [unit(0, 0), unit(1, 2)], deaths, -1)).toBeNull();
  });
});

describe('still alive, of matches loaded together', () => {
  // Two matches on one clock, 0 to 30 s each: a and c only in the first, d and e only in the second, b in both and out of the first after 10 s.
  const rows: [number, number, number, number][] = [
    [0, 0, 0, 0], [0, 0, 0, 30], [1, 0, 0, 0], [1, 0, 0, 10], [2, 0, 1, 0], [2, 0, 1, 30],
    [1, 1, 0, 0], [1, 1, 0, 30], [3, 1, 0, 0], [3, 1, 0, 30], [4, 1, 1, 0], [4, 1, 1, 30],
  ];
  const at = (k: number) => rows.map((r) => r[k]);
  const of = (extra: Partial<Dataset> = {}): Dataset => ({
    ...data([]),
    count: rows.length,
    time: Float32Array.from(at(3)),
    personId: Uint32Array.from(at(0)),
    personLabels: ['a', 'b', 'c', 'd', 'e'],
    teamId: Uint16Array.from(at(2)),
    sessionId: Uint16Array.from(at(1)),
    sessionLabels: ['first', 'second'],
    sessionStart: [0, 0],
    sessionEnd: [30, 30],
    ...extra,
  }) as unknown as Dataset;
  const unit = (team: number, person: number, span: [number, number] = [0, 30]): Unit => ({ key: `${person}`, name: '', vehicle: '', vehicles: [''], kind: 'player', team, persons: [person], spans: [span] });
  const units = [unit(0, 0), unit(0, 1), unit(1, 2), unit(0, 3), unit(1, 4)];
  const none = { start: new Int32Array(6), from: new Float64Array(0), to: new Float64Array(0), any: true };
  it.each([
    ['read off the rows', {}],
    ['known from the load', { personSession: Uint32Array.of(0, MANY_SESSIONS, 0, 1, 1) }],
  ])('counts who is in the match shown, for as long as they are in it (%s)', (_, extra) => {
    const ends = (session: number) => aliveChart(of(extra), units, none, session)!.values.map((v) => [v[0], v.at(-1)]);
    expect(ends(0)).toEqual([[2, 1], [1, 1]]);
    expect(ends(1)).toEqual([[2, 2], [1, 1]]);
  });
});

describe('who is first where', () => {
  it('gives every named place its least time from each start, the closest races first', async () => {
    const bin = readFileSync(new URL('../../tactics/movemap/fixtures/movemap-parity.movemap.bin', import.meta.url));
    const m = await parseMoveMap(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer);
    const list = firstThere(m, 'all', true);
    expect(list.length).toBeGreaterThan(0);
    for (const a of list) {
      expect(m.obs!.places).toContain(a.place);
      expect(a.seconds).toHaveLength(startsOf(m).length);
      expect(Math.min(...a.seconds)).toBeLessThan(Infinity);
    }
    const none = arrivals(m, [{ t: new Float64Array(m.y.length).fill(Infinity) }]);
    expect(none).toEqual([]);
  });
});

describe('an open sign', () => {
  const at = (ax: number, ay: number) => keptIn(ax, ay, [-150, -260], 300, 220, 900, 400);
  it('is whole in the view while its place is in it', () => {
    expect(at(450, 390)).toEqual([300, 130]);
    expect(at(450, 100)).toEqual([300, 4]);
    expect(at(20, 390)[0]).toBe(4);
    expect(at(890, 390)[0]).toBe(900 - 300 - 4);
  });
  it('goes out of it with the place, without a jump', () => {
    expect(at(450, 0)[1]).toBe(4);
    expect(at(450, -1)[1]).toBe(3);
    expect(at(450, -400)[1]).toBe(-396);
    expect(at(1300, 390)[0]).toBe(996);
  });
  it('keeps its head where the view is smaller than it', () => {
    expect(keptIn(100, 100, [0, 0], 300, 220, 200, 150)).toEqual([4, 4]);
  });
});
