import { describe, expect, it } from 'vitest';
import { CANON } from '../data/canonical';
import { splitHasTwoSides } from '../data/validate';
import { buildSplitTable, filterColumnData, splitSideCounts } from '../render/filterTables';
import { coreColumnName } from '../render/native/framePacket';
import type { Dataset, SplitRule } from '../state/types';
import { FULL_SCOPE } from '../volumes/stats';
import type { Volume } from '../volumes/volume';
import { effectWord, falseFinds, isFew, studentP } from './evidence';
import { BOTH, FIRST, isPairColumn, keepPair, NEITHER, pairName, pairOf, pairRecipe, pairSideOf, pairSplit, readPairRecipe, SECOND } from './pair';
import { pairSync, preparePair } from './pairRun';
import { buildSchema, prepare, versusSync, type GroupSetup, type Setup } from './run';

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

/** `matches` matches; every row a kill or a death at a random place, a person walking one unit a second. */
function data(matches: number, perMatch: number, seed = 7, killShare: (match: number, team: number) => number = () => 0.5): Dataset {
  const n = matches * perMatch;
  const r = rng(seed);
  const px = new Float32Array(n);
  const pz = new Float32Array(n);
  const e = new Uint32Array(n);
  const team = new Uint16Array(n);
  const session = new Uint32Array(n);
  const time = new Float32Array(n);
  const person = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const m = Math.floor(i / perMatch);
    session[i] = m;
    time[i] = m * 1000 + (i % perMatch);
    team[i] = r() < 0.5 ? 0 : 1;
    person[i] = team[i];
    px[i] = r() * 100;
    pz[i] = r() * 100;
    e[i] = r() < killShare(m, team[i]) ? 0 : 1;
  }
  const at = (f: (m: number) => number) => Float32Array.from({ length: matches }, (_, m) => f(m));
  return {
    id: 'p', name: 'pair', count: n, px, py: new Float32Array(n), pz, time, epochMs: null, lifetime: new Float32Array(n).fill(1), maxLifetimeGap: 1,
    personShared: null, yaw: null, pitch: null, personId: person, teamId: team, personLabels: ['a', 'b'], teamLabels: ['Red', 'Blue'],
    sessionId: session, sessionLabels: Array.from({ length: matches }, (_, m) => `m${m}`), sessionRows: new Uint32Array(matches).fill(perMatch),
    sessionStart: at((m) => m * 1000), sessionEnd: at((m) => m * 1000 + perMatch - 1),
    personTeam: null, personSlot: null, teamSizes: new Uint32Array([1, 1]),
    attrs: [{ name: CANON.event, kind: 'category', data: e, min: 0, max: 1, categories: ['kill', 'death'] }],
    warnings: [], bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 1, maxZ: 100 }, timeRange: [0, matches * 1000], timeSorted: true,
  } as unknown as Dataset;
}

const area = (id: string, x0: number, x1: number): Volume => ({
  id, name: id, color: '#3987e5', visible: true, op: 'include',
  shape: { kind: 'prism', points: [[x0, -1], [x1, -1], [x1, 101], [x0, 101]], floor: -1, ceil: 1 },
});
const ridge = area('ridge', 0, 40);
const ford = area('ford', 60, 101);
const made: GroupSetup = { label: 'Ridge: made', filter: 'event == "kill"', areas: ['ridge'] };
const lost: GroupSetup = { label: 'Ford: lost', filter: 'event == "death"', areas: ['ford'] };
const setup = (groups: GroupSetup[], areas = [ridge, ford]): Setup => ({ region: { mode: 'all', volumes: [] }, groups, areas, split: null, dim: null, metrics: [{ id: 'rows', name: 'rows', expr: 'count()', unit: 'count' }], ref: 0 });

/** The slow, plain way: asks each row. */
function brute(ds: Dataset, kind: number, from: number, to: number, outside = false): number {
  const e = ds.attrs[0].data;
  let n = 0;
  for (let i = 0; i < ds.count; i++) if (e[i] === kind && (ds.px[i] >= from && ds.px[i] <= to) !== outside) n++;
  return n;
}

describe('groups in areas', () => {
  const ds = data(6, 4000);
  it('count exactly the rows in their own area that pass their own filter', () => {
    const p = prepare(ds, setup([made, lost, { ...made, outside: true }, { label: 'both areas', filter: '', areas: ['ridge', 'ford'] }]), FULL_SCOPE);
    expect(p.groupErrors).toEqual([null, null, null, null]);
    const res = versusSync(ds, p);
    const rows = (g: number) => res.rows.find((r) => r.g === g && r.s === -1)!.rows;
    expect(rows(0)).toBe(brute(ds, 0, 0, 40));
    expect(rows(1)).toBe(brute(ds, 1, 60, 101));
    expect(rows(2)).toBe(brute(ds, 0, 0, 40, true));
    expect(rows(3)).toBe(brute(ds, 0, 0, 40) + brute(ds, 1, 0, 40) + brute(ds, 0, 60, 101) + brute(ds, 1, 60, 101));
  });
  it('a group whose area is gone says so and counts nothing, never the whole map', () => {
    const p = prepare(ds, setup([made, lost], [ridge]), FULL_SCOPE);
    expect(p.groupErrors[0]).toBeNull();
    expect(p.groupErrors[1]?.key).toBe('noArea');
    expect(versusSync(ds, p).rows.find((r) => r.g === 1 && r.s === -1)?.rows ?? 0).toBe(0);
  });
});

describe('two groups on the map', () => {
  const ds = data(6, 4000);
  it('marks every row, the same in any chunking', () => {
    const codes = pairSync(ds, [made, lost], [ridge, ford]);
    const both = pairSync(ds, [{ label: 'a', filter: '', areas: ['ridge'] }, made], [ridge]);
    const e = ds.attrs[0].data;
    for (let i = 0; i < ds.count; i++) {
      const a = ds.px[i] <= 40 && e[i] === 0;
      const b = ds.px[i] >= 60 && e[i] === 1;
      expect(codes[i]).toBe(a ? FIRST : b ? SECOND : NEITHER);
      expect(both[i]).toBe(ds.px[i] > 40 ? NEITHER : e[i] === 0 ? BOTH : FIRST);
    }
    expect(pairSync(ds, [made, lost], [ridge, ford], 777)).toEqual(codes);
  });
  it('groups by speed follow each player across the chunks', () => {
    const g: GroupSetup[] = [{ label: 'fast', filter: 'speed > 20' }, { label: 'all', filter: '' }];
    expect(pairSync(ds, g, [], 501)).toEqual(pairSync(ds, g, []));
    expect(pairSync(ds, g, []).some((c) => c === BOTH)).toBe(true);
  });
  it('a row without a place is in no group', () => {
    const d = data(1, 50);
    d.px[3] = NaN;
    expect(pairSync(d, [{ label: 'all', filter: '' }, { label: 'all', filter: '' }], [])[3]).toBe(NEITHER);
  });
  it('is drawn as an ordinary difference: signs, counts, and one side alone', () => {
    const recipe = pairRecipe(made, lost, [ridge, ford, area('unused', 0, 1)]);
    expect(recipe.areas.map((a) => a.id)).toEqual(['ridge', 'ford']);
    const split = pairSplit(recipe) as SplitRule & { column: string };
    expect(isPairColumn(split.column)).toBe(true);
    expect(coreColumnName(split.column)).toMatch(/^@pair:[0-9a-z]+$/);
    // Not worked out yet: nothing is drawn, and it says why.
    expect(buildSplitTable(ds, split).problem).toBe('counting');
    expect(splitHasTwoSides(split, ds)).toBe(true);
    const kept = keepPair(ds, split.column, pairSync(ds, recipe.groups, recipe.areas));
    expect(kept.counts).toEqual([brute(ds, 0, 0, 40), brute(ds, 1, 60, 101), 0]);
    const table = buildSplitTable(ds, split);
    expect([table.problem, table.mode, table.column]).toEqual([null, 1, split.column]);
    expect(filterColumnData(ds, split.column)).toBe(kept.codes);
    expect(splitSideCounts(ds, 0, ds.count, [], null, table)).toMatchObject({ positive: kept.counts[0], negative: kept.counts[1], exact: true });
    const second = pairSplit(recipe, 'second');
    expect(pairSideOf(second)).toBe('second');
    expect(splitSideCounts(ds, 0, ds.count, [], null, buildSplitTable(ds, second))).toMatchObject({ positive: kept.counts[1], negative: 0 });
    // Another pair's name finds nothing here.
    expect(pairOf(ds, pairName({ ...recipe, groups: [made, made] }))).toBeNull();
  });
  it('is named by what decides the rows', () => {
    const r = pairRecipe(made, lost, [ridge, ford]);
    expect(pairName({ ...r, groups: [{ ...made, label: 'Another name' }, lost] })).toBe(pairName(r));
    expect(pairName({ ...r, areas: [area('ridge', 0, 41), ford] })).not.toBe(pairName(r));
    expect(pairName({ ...r, groups: [{ ...made, outside: true }, lost] })).not.toBe(pairName(r));
  });
  it('comes back from a saved view whole, and refuses nonsense', () => {
    const r = pairRecipe(made, { ...lost, source: { column: 'match', values: ['m1'] } }, [ridge, ford]);
    const back = readPairRecipe(JSON.parse(JSON.stringify(r)))!;
    expect(pairName(back)).toBe(pairName(r));
    expect(readPairRecipe({ groups: [made] })).toBeNull();
    expect(readPairRecipe({ groups: [made, { label: 'x', filter: 'y'.repeat(5000) }] })).toBeNull();
    expect(readPairRecipe({ groups: [made, lost], areas: [{ id: 'x', shape: { kind: 'nothing' } }] })!.areas).toEqual([]);
  });
  it('says the first mistake', () => {
    expect(preparePair(ds, [made, { label: 'x', filter: 'nothing == 3' }], [ridge]).error).toBeTruthy();
  });
});

describe('how sure a difference is', () => {
  it("knows Student's t", () => {
    // Table values: t(10) = 2.228 and t(3) = 3.182 are the two-sided 5 % points.
    expect(studentP(2.228, 10)).toBeCloseTo(0.05, 3);
    expect(studentP(-3.182, 3)).toBeCloseTo(0.05, 3);
    expect(studentP(0, 5)).toBe(1);
  });
  it('words sizes and few moments', () => {
    expect([0.1, -0.3, 0.6, -2].map(effectWord)).toEqual(['tiny', 'small', 'medium', 'large']);
    expect([isFew({ rows: 29, clusters: 9 }), isFew({ rows: 500, clusters: 2 }), isFew({ rows: 30, clusters: 0 })]).toEqual([true, true, false]);
    expect(falseFinds([0.01, 0.04, 0.5, NaN])).toEqual({ clear: 2, chance: 0.08 });
  });
  const share = { id: 'share', name: 'share', expr: 'countIf(event == "kill") / count()', unit: '%' };
  const teams: GroupSetup[] = [{ label: 'Red', filter: 'team == "Red"' }, { label: 'Blue', filter: 'team == "Blue"' }];
  const run = (ds: Dataset) => {
    const res = versusSync(ds, prepare(ds, { ...setup(teams), metrics: [share] }, FULL_SCOPE));
    const i = res.rows.findIndex((r) => r.g === 1 && r.s === -1);
    return { p: res.metrics[0].p[i], q: res.metrics[0].q[i], effect: res.metrics[0].effect[i] };
  };
  it('calls few differences real where there are none', () => {
    let wrong = 0;
    const N = 120;
    for (let k = 0; k < N; k++) if (run(data(12, 120, 1000 + k * 17)).p < 0.05) wrong++;
    // 5 % expected; the resampling is a little rough with 12 matches.
    expect(wrong / N).toBeLessThan(0.11);
    expect(wrong).toBeGreaterThan(0);
  });
  it('finds a real one, and q is never below p', () => {
    const r = run(data(12, 400, 3, (_, team) => (team ? 0.65 : 0.45)));
    expect(r.p).toBeLessThan(0.001);
    expect(r.q).toBeGreaterThanOrEqual(r.p);
    expect(r.effect).toBeGreaterThan(0.8);
  });
});

// A column given back to the files when memory was short: the group had no rows then, and nothing said why.
it('a column no longer in memory is a mistake said, never a group without rows', () => {
  const ds = data(1, 4);
  ds.attrs.push({ name: 'damage', kind: 'number', data: Float32Array.from([80, 20, 60, 70]), min: 20, max: 80 } as Dataset['attrs'][number]);
  const schema = buildSchema(ds);
  const setup: Setup = { region: { mode: 'all', volumes: [] }, groups: [{ label: 'hard', filter: 'damage > 50' }], split: null, dim: null, metrics: [{ id: 'm', name: 'm', expr: 'sum(damage)', unit: '' }], ref: 0 };
  expect(prepare(ds, setup, FULL_SCOPE, schema).groupErrors).toEqual([null]);
  ds.attrs.pop();
  const p = prepare(ds, setup, FULL_SCOPE, schema);
  expect(p.groupErrors[0]?.key).toBe('unknownColumn');
  expect(p.metricErrors.get('m')?.key).toBe('unknownColumn');
});
