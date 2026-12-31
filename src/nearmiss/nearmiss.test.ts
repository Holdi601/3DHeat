import { describe, expect, it } from 'vitest';
import { eventKindOf } from '../data/canonical';
import { cs2Rows, datasetOf, tankRows } from './fixture';
import { setColumnAsk } from '../data/columnWant';
import { nearMissesOf, NEARMISS_COLUMNS } from './model';
import { nearMissColumns } from '../data/automap';
import { closestMisses, dirOf, gameOf, hasNearMisses, isNearMissLabel, kindOf, limitsOf, nearMissRows, readNearMisses, situationsOf, type NearMiss } from './model';
import { hitSpotsSoon } from './hitSpots';
import { bandIndex, countedOf, filterMisses, groupMisses, sentenceOf, summarize, HIST_BINS } from './stats';
import { eachPlace, heatBox, heatView, missWeights, WEIGHT_COLUMN, type MissCount } from './place';
import { nearMissHeat } from './engineHeat';
import { useNearMiss } from '../state/nearMissStore';
import { heightSteps, type HeightCounts } from '../cut/heights';
import type { DrawnRows } from '../render/pick';
import type { ActiveFilter } from '../render/types';
import { missesAt, NearMissLayer } from '../render/nearMissLines';
import { kindsOfEvent } from '../ui/docks/jump';
import { summarisePlace } from '../ui/heatInspect/placeSummary';
import { missesOnUnit, unitMisses } from './unit';
import { rowShare, sourceRow } from '../data/rowPart';
import { filterColumnData, PERSON_FILTER_COLUMN } from '../render/filterTables';

describe('near-miss rows', () => {
  it('say the same range in metres at any scale of the load', () => {
    const rangeAt = (scale: number) => {
      const d = datasetOf(cs2Rows().map((r) => ({ ...r, x: (r.x ?? 0) * scale, y: (r.y ?? 0) * scale, z: (r.z ?? 0) * scale })), { scale });
      d.entitySize = 32 * scale;
      return readNearMisses(d).misses.map((m) => m.range).find((r) => r) ?? 0;
    };
    expect(rangeAt(1)).toBeGreaterThan(1);
    // Read in metres by hand (0.0254): a CS2 player is 0.8 m wide then (and 1.6 % of rounding in that size).
    expect(rangeAt(0.0254) / rangeAt(1)).toBeCloseTo(1, 1);
  });

  it('are a canonical event kind of their own', () => {
    expect(eventKindOf('nearmiss')).toBe('nearmiss');
    expect(eventKindOf('near_miss')).toBe('nearmiss');
    expect(eventKindOf('miss')).toBe('miss');
    expect(isNearMissLabel('NearMiss')).toBe(true);
    expect(isNearMissLabel('miss')).toBe(false);
  });

  it('round a unit are those the filters of its hits let through', () => {
    const rows = tankRows(12).map((r, i) => ({ ...r, match: i % 2 ? 'A' : 'B', weaponName: r.weapon === '88mm_gun' ? 'KwK 36' : 'Rh 120' }));
    const all = readNearMisses(datasetOf(rows)).misses;
    const on = (f: object, keep: ((x: number, y: number, z: number) => boolean) | null = null) =>
      missesOnUnit(all, 'us_m1_abrams', 'x', { matches: null, shooters: null, weapons: null, areaBy: 'victim', ...f }, keep);
    expect(on({}).length).toBe(12);
    // Until 2026-12-31 the misses of every match, gun and shooter stood round the hits of the one picked.
    expect(on({ matches: ['A'] }).length).toBe(6);
    expect(on({ shooters: ['Far'] }).length).toBe(3);
    // By the name the filter's list offers, which is the hits'.
    expect(on({ weapons: ['Rh 120'] }).length).toBe(3);
    expect(on({ weapons: [] }).length).toBe(0);
    // The area by the one missed, or by who shot.
    const near = (_x: number, _y: number, z: number) => Math.abs(z) < 700;
    expect(on({}, near).length).toBe(12);
    expect(on({ areaBy: 'shooter' }, near).length).toBe(9);
    expect(missesOnUnit(all, 'other', 'x', { matches: null, shooters: null, weapons: null, areaBy: 'victim' }, null).length).toBe(0);
  });

  it('are read with kinds, roles, offsets and places', () => {
    const d = datasetOf(tankRows(12));
    expect(hasNearMisses(d)).toBe(true);
    expect(nearMissRows(d).length).toBe(12);
    const set = readNearMisses(d);
    expect(set.misses.length).toBe(12);
    expect(set.hasFrom && set.hasImpact && set.hasLocal).toBe(true);
    const short = set.misses.find((m) => m.kind === 'short')!;
    expect(short.impact).not.toBeNull();
    expect(short.passUp).toBeCloseTo(0.4);
    const pass = set.misses.find((m) => m.kind === 'under')!;
    expect(pass.local![1]).toBeLessThan(0);
    // The shooter 600 m away (metres table).
    const near = set.misses.find((m) => m.shooter === 'Gunner')!;
    expect(near.range).toBeGreaterThan(590);
    expect(near.range).toBeLessThan(610);
    expect(set.misses.every((m) => m.role === 'target')).toBe(true);
  });

  it('skip a row without a miss distance and read unknown kinds as passing', () => {
    const d = datasetOf([{ time: 1, event: 'nearmiss', who: 'A', other: 'B' }, { time: 2, event: 'nearmiss', who: 'A', other: 'B', missDistance: 1, missKind: 'weird' }]);
    const set = readNearMisses(d);
    expect(set.misses.length).toBe(1);
    expect(set.misses[0].kind).toBe('beside');
    expect(kindOf(' SHORT ')).toBe('short');
  });

  it('tell rows converted without the level (missLevel 0) from checked and unwritten ones', () => {
    const d = datasetOf([
      { time: 1, event: 'nearmiss', who: 'A', other: 'B', missDistance: 1, missLevel: 0 },
      { time: 2, event: 'nearmiss', who: 'A', other: 'B', missDistance: 1, missLevel: 1 },
      { time: 3, event: 'nearmiss', who: 'A', other: 'B', missDistance: 1 },
    ]);
    expect(readNearMisses(d).misses.map((m) => m.wallsUnchecked)).toEqual([true, false, false]);
  });

  it('are loaded whenever the file has them, a converter list or not (automap)', () => {
    expect(nearMissColumns([...NEARMISS_COLUMNS, 'x'])).toEqual([...NEARMISS_COLUMNS]);
    expect(nearMissColumns(['missKind', 'x'])).toEqual([]);
  });

  it('a dataset without them has none', () => {
    const d = datasetOf([{ time: 0, event: 'position', who: 'A' }]);
    expect(hasNearMisses(d)).toBe(false);
    expect(readNearMisses(d).misses.length).toBe(0);
  });
});

describe('directions', () => {
  const m = (kind: NearMiss['kind'], local: [number, number, number] | null) => ({ kind, local });
  it('come from the kind first, then the larger level offset', () => {
    expect(dirOf(m('short', [10, -1, 0]))).toBe('short');
    expect(dirOf(m('cover', null))).toBe('cover');
    expect(dirOf(m('over', [0, 2, 0]))).toBe('high');
    expect(dirOf(m('under', [0, -2, 0]))).toBe('low');
    expect(dirOf(m('beside', [3, 0.2, 0.4]))).toBe('ahead');
    expect(dirOf(m('beside', [-3, 0, 0.4]))).toBe('behind');
    expect(dirOf(m('beside', [0.1, 1.5, -0.3]))).toBe('left');
    expect(dirOf(m('beside', [0.1, 1.5, 0.3]))).toBe('right');
  });
});

describe('situations', () => {
  it('group by the written burst: a burst of four counts once', () => {
    const set = readNearMisses(datasetOf(cs2Rows(5, 4), { up: 'z' }));
    expect(set.misses.length).toBe(20);
    expect(set.situations).toBe(5);
    expect(closestMisses(set.misses).size).toBe(5);
  });

  it('without a burst column, by the shooter, the victim and the gap', () => {
    const base = { situation: 0 } as unknown as NearMiss;
    const at = (time: number, shooter: string): NearMiss => ({ ...base, time, shooter, victim: 'V', session: 0, row: time * 10 });
    const misses = [at(0, 'A'), at(0.5, 'A'), at(1.2, 'A'), at(5, 'A'), at(0.2, 'B')];
    const s = situationsOf(misses, null, 1);
    expect(s).toBe(3);
    expect(misses[0].situation).toBe(misses[2].situation);
    expect(misses[3].situation).not.toBe(misses[0].situation);
    expect(misses[4].situation).not.toBe(misses[0].situation);
  });

  it('an empty burst is a situation of its own', () => {
    const base = { situation: 0, shooter: 'A', victim: 'V', session: 0 } as unknown as NearMiss;
    const misses = [{ ...base, row: 1 }, { ...base, row: 2 }];
    expect(situationsOf(misses, ['', ''], 1)).toBe(2);
  });
});

describe('limits', () => {
  it('per game from the schema table', () => {
    expect(limitsOf('cs2', []).near).toBe(0.5);
    expect(limitsOf('warthunder', []).far).toBe(10);
    expect(limitsOf('wows', []).far).toBe(150);
    expect(gameOf({ axes: { game: 'Squad' }, attrs: [] } as unknown as Parameters<typeof gameOf>[0])).toBe('squad');
    // A bullet's near is 0.5 m: the rows say so, the bands are the game's.
    const squad = limitsOf('squad', [{ distance: 0.25, near: 0.5 }, { distance: 1.9, near: 1 }]);
    expect([squad.near, squad.far, squad.bands[0]]).toEqual([0.5, 1.9, 50]);
  });
  it('else from missNear and the farthest row', () => {
    const l = limitsOf(null, [{ distance: 1, near: 0.5 }, { distance: 3, near: 1 }, { distance: 6, near: 1 }]);
    // A share of 1 is at the threshold or anywhere past it: only the first row says where it lies.
    expect(l.near).toBe(2);
    expect(l.far).toBe(6);
  });
});

describe('how far shots pass by', () => {
  const set = readNearMisses(datasetOf(tankRows(120), { game: 'warthunder' }));
  it('summarises the median, spread, directions and histogram', () => {
    const s = summarize(set, set.misses, false);
    expect(s.shots).toBe(120);
    expect(s.p25).toBeLessThanOrEqual(s.median);
    expect(s.median).toBeLessThanOrEqual(s.p75);
    expect(s.main).toBe('low');
    expect(s.shares.short).toBeCloseTo(1 / 3, 1);
    expect(s.hist.length).toBe(HIST_BINS);
    expect(s.hist.reduce((a, b) => a + b, 0)).toBe(120);
    expect(s.far).toBe(10);
  });
  it('says it in one sentence', () => {
    const s = summarize(set, set.misses, false);
    expect(sentenceOf(s)).toMatch(/Usually 1(\.\d)? m too low/);
    const shorts = summarize(set, set.misses.filter((m) => m.kind === 'short'), false);
    expect(sentenceOf(shorts)).toMatch(/^100 % of the misses land short, usually 1\d m in front$/);
    expect(sentenceOf(summarize(set, [], false))).toBe('');
  });
  it('groups by distance band, near to far, and by weapon', () => {
    const bands = groupMisses(set, set.misses, 'band', false);
    expect(bands.map((b) => b.key)).toEqual(['2', '3']);
    expect(bands[1].label).toBe('over 800 m');
    expect(sentenceOf(bands[1].summary, bands[1].label)).toMatch(/, at over 800 m$/);
    const weapons = groupMisses(set, set.misses, 'weapon', false);
    expect(weapons[0].summary.shots).toBeGreaterThan(weapons[1].summary.shots);
    expect(bandIndex(null, [1])).toBe(-1);
  });
  it('filters by distance and role', () => {
    expect(filterMisses(set.misses, { hi: 2 }).every((m) => m.distance <= 2)).toBe(true);
    expect(filterMisses(set.misses, { lo: 5 }).every((m) => m.kind === 'short')).toBe(true);
  });
});

describe('heat placements', () => {
  const d = datasetOf(tankRows(9));
  const set = readNearMisses(d);
  const at = (place: 'target' | 'shooter' | 'impact') => heatView(d, set, { show: 'misses', count: 'shots', place, bystanders: true });
  it('target leaves the rows where they are', () => {
    const { view, unplaced } = at('target');
    expect([...view.pz]).toEqual(set.misses.map((m) => d.pz[m.row]));
    expect(unplaced).toBe(0);
  });
  it('shooter puts each at its shooter', () => {
    const { view } = at('shooter');
    expect([...view.pz]).toEqual(set.misses.map((m) => m.from![2]));
    expect(view.count).toBe(9);
  });
  it('impact keeps rows without an impact out of the heat', () => {
    const { view, unplaced } = at('impact');
    const landed = set.misses.filter((m) => m.impact);
    expect(landed.length).toBeGreaterThan(0);
    expect([...view.pz]).toEqual(landed.map((m) => m.impact![2]));
    expect(unplaced).toBe(set.misses.length - landed.length);
  });
});

describe('misses round a unit', () => {
  const set = readNearMisses(datasetOf(tankRows(30)));
  it('stand at their offset from the centre, never on the hull; short ones on the ground', () => {
    const u = unitMisses(set.misses, { centre: [0, 1.2, 0], groundY: 0 });
    expect(u.length).toBe(30);
    for (const p of u) {
      if (p.miss.kind === 'short') expect(p.p[1]).toBe(0);
      else expect(p.p[1]).toBeCloseTo(1.2 + p.miss.local![1]);
      expect(p.heat).toBeGreaterThan(0);
      expect(p.heat).toBeLessThanOrEqual(1);
    }
  });
});

describe('the near-miss heat', () => {
  // A hit on the target beside the misses: canonical event column as the load adds it.
  const withHits = () => {
    const rows = [...tankRows(9), { time: 100, event: 'hit', who: 'Target', x: 0, y: 0, z: 0, other: 'Gunner', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 0, fromX: 50, fromY: 2, fromZ: 600 }];
    const d = datasetOf(rows);
    const raw = d.attrs.find((a) => a.name === 'event')!;
    d.attrs.push({ ...raw, name: 'Event type', categories: raw.categories!.map((c) => (c === 'nearmiss' ? 'nearmiss' : c === 'hit' ? 'hit' : 'position')) });
    return d;
  };
  it('counts a situation once, every shot when asked', () => {
    const d = datasetOf(tankRows(9));
    const set = readNearMisses(d);
    const sit = missWeights(set, { show: 'misses', count: 'situations', place: 'target', bystanders: true });
    const shots = missWeights(set, { show: 'misses', count: 'shots', place: 'target', bystanders: true });
    const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);
    expect(sum(shots.weight)).toBe(9);
    expect(sum(sit.weight)).toBeCloseTo(set.situations);
    // Only the rows that add to it, in the load's order.
    expect([...shots.rows]).toEqual(set.misses.map((m) => m.row));
    expect(sit.rows.length).toBe(set.situations);
    expect(sit.rows.includes(0)).toBe(false);
  });
  it('adds the hits under fire and takes them off in the share', () => {
    const d = withHits();
    const set = readNearMisses(d);
    const under = missWeights(set, { show: 'underFire', count: 'shots', place: 'target', bystanders: true }, hitSpotsSoon(d));
    const share = missWeights(set, { show: 'share', count: 'shots', place: 'target', bystanders: true }, hitSpotsSoon(d));
    const hitRow = under.rows.indexOf(d.count - 1);
    expect(hitRow).toBe(under.rows.length - 1);
    expect(under.hits).toBe(1);
    expect(under.weight[hitRow]).toBe(1);
    expect(share.weight[hitRow]).toBe(-1);
    expect(under.distance[hitRow]).toBe(0);
  });
  it('the renderer is given the rows that count, at their places, and the dataset stays as it is', () => {
    const d = withHits();
    const set = readNearMisses(d);
    const before = d.px.slice();
    const a = heatView(d, set, { show: 'underFire', count: 'shots', place: 'shooter', bystanders: true }, hitSpotsSoon(d));
    expect([...d.px]).toEqual([...before]);
    expect(d.attrs.some((c) => c.name.startsWith(WEIGHT_COLUMN))).toBe(false);
    // The hit stands at its shooter too.
    expect(a.view.count).toBe(set.misses.length + 1);
    expect(a.view.pz[a.view.count - 1]).toBe(600);
    expect(sourceRow(a.view, a.view.count - 1)).toBe(d.count - 1);
    expect(sourceRow(d, 3)).toBe(3);
    const b = heatView(d, set, { show: 'underFire', count: 'situations', place: 'target', bystanders: true }, hitSpotsSoon(d));
    expect(b.weightColumn).not.toBe(a.weightColumn);
    expect(b.view.attrs.filter((c) => c.name.startsWith(WEIGHT_COLUMN)).length).toBe(1);
    // At the target nothing is moved; who, when and every column are the row's own.
    const rows = Array.from({ length: b.view.count }, (_, i) => sourceRow(b.view, i));
    expect([...b.view.px]).toEqual(rows.map((r) => d.px[r]));
    expect([...b.view.time!]).toEqual(rows.map((r) => d.time![r]));
    expect([...b.view.personId!]).toEqual(rows.map((r) => d.personId![r]));
    for (const name of ['event', 'missDistance']) {
      const of = d.attrs.find((c) => c.name === name)!, part = b.view.attrs.find((c) => c.name === name)!;
      expect([...part.data], name).toEqual(rows.map((r) => of.data[r]));
      expect(part.categories).toBe(of.categories);
    }
  });

  it('is drawn the same of a load the core holds: nothing of the core\'s is taken for these rows', () => {
    const d = withHits();
    const held = { ...d, native: { handle: 7, rows: d.count * 4, pageStep: 4, chunks: [], shared: false, onDemand: [], whole: Uint8Array.from({ length: d.count }, (_, r) => (r ? 1 : 0)) } } as typeof d;
    const o = { show: 'underFire', count: 'shots', place: 'shooter', bystanders: true } as const;
    const [a, b] = [d, held].map((x) => heatView(x, readNearMisses(x), o, hitSpotsSoon(x)));
    expect(b.view.native).toBeUndefined();
    expect(b.view.count).toBe(a.view.count);
    for (const k of ['px', 'py', 'pz', 'time', 'personId', 'teamId'] as const) expect([...(b.view[k] ?? [])], k).toEqual([...(a.view[k] ?? [])]);
    // Every one of them is there, so each counts one; of the rest every fourth is.
    expect(rowShare(b.view)!(0)).toBe(1);
    expect(rowShare(held)!(0)).toBe(4);
    expect(rowShare(a.view)).toBeNull();
    // A filter's column, the persons and one worked out on the load since.
    expect(Array.from(filterColumnData(b.view, PERSON_FILTER_COLUMN)!)).toEqual([...b.view.personId!]);
    held.attrs.push({ name: 'late', kind: 'number', data: Float32Array.from({ length: d.count }, (_, r) => r), min: 0, max: d.count - 1 });
    expect(Array.from(filterColumnData(b.view, 'late')!)).toEqual(Array.from({ length: b.view.count }, (_, i) => sourceRow(b.view, i)));
    expect(filterColumnData(b.view, 'never')).toBeNull();
  });
});

describe('replay and jumps', () => {
  it('draw the misses of the last seconds only', () => {
    const set = readNearMisses(datasetOf(tankRows(20)));
    const sorted = [...set.misses].sort((a, b) => a.time - b.time);
    const at = missesAt(sorted, 20);
    expect(at.every((m) => m.time <= 20 && m.time >= 20 - 3)).toBe(true);
    expect(at.length).toBeGreaterThan(0);
  });
  it('near misses are a jump kind of their own, not a shot', () => {
    expect(kindsOfEvent('nearmiss')).toEqual(['nearMiss']);
    expect(kindsOfEvent('shot')).toEqual(['shots']);
  });
  it('the pick card says the miss distance at a place', () => {
    const d = datasetOf(tankRows(10));
    const rows = Uint32Array.from(readNearMisses(d).misses.map((m) => m.row));
    const s = summarisePlace(d, rows, new Float32Array(rows.length).fill(1));
    expect(s.miss!.n).toBe(10);
    expect(s.miss!.median).toBeGreaterThan(0);
  });
});

describe('columns still in the files', () => {
  it('give nothing yet and are read once they are here', () => {
    const d = datasetOf(tankRows(6));
    setColumnAsk(() => true);
    expect(nearMissesOf(d).misses.length).toBe(0);
    setColumnAsk(null);
    expect(nearMissesOf(d).misses.length).toBe(6);
  });
});

describe('the closest point', () => {
  it('is read where written, and the replay line ends there', () => {
    const rows = tankRows(3).map((r) => (r.event === 'nearmiss' ? { ...r, closeX: 1, closeY: 2.5, closeZ: 3 } : r));
    const d = datasetOf(rows);
    const set = readNearMisses(d);
    expect(set.misses[0].close).toEqual([1, 2.5, 3]);
    expect(readNearMisses(datasetOf(tankRows(3))).misses[0].close).toBeNull();
    const layer = new NearMissLayer();
    // A passing miss (the first is short: it goes to its impact), alone in its moment.
    const t = set.misses[1].time;
    const out = layer.build(d, t, -1, null, 0)!;
    // The last miss drawn is this one; its first line: shooter to the closest point.
    const shown = missesAt([...set.misses].sort((a, b) => a.time - b.time), t);
    expect(shown[shown.length - 1]).toBe(set.misses[1]);
    // Lines of the short miss before it: 3 (path, two arms of the cross), 2 vertices of 7 floats each.
    const at = 3 * 2 * 7;
    expect([out.data[at + 7], out.data[at + 8], out.data[at + 9]]).toEqual([1, 2.5, 3]);
  });
});

describe('the cross of a far miss', () => {
  it('is never wider than the game\'s near', () => {
    const row = { time: 10, event: 'nearmiss', who: 'V', x: 0, y: 0, z: 0, other: 'S', missKind: 'beside', missDistance: 40, missNear: 1, fromX: 900, fromY: 1, fromZ: 0, closeX: 0, closeY: 1, closeZ: 40 };
    const d = datasetOf([row, { ...row, time: 90, missDistance: 0.5, closeZ: 0.5 }]);
    const near = readNearMisses(d).limits.near;
    const out = new NearMissLayer().build(d, 10.5, -1, null, 0)!;
    // The path first, then the cross's first arm along x.
    expect(out.data[21] - out.data[14]).toBeCloseTo(2 * near, 4);
    expect(near).toBeLessThan(20);
  });
});

describe('a recording without heights', () => {
  it('has its shooters level with the one missed: a line to draw, a range over the ground', () => {
    const d = datasetOf(tankRows(3).map((r) => (r.event === 'nearmiss' ? { ...r, fromY: NaN, impactY: NaN } : r)));
    const { misses } = readNearMisses(d);
    const m = misses[misses.length - 1];
    expect(m.from).not.toBeNull();
    expect(m.from![1]).toBe(m.at[1]);
    expect(m.range).toBeGreaterThan(100);
    // Nothing written at all stays unknown.
    expect(readNearMisses(datasetOf(tankRows(3).map((r) => ({ ...r, fromX: NaN, fromY: NaN, fromZ: NaN })))).misses[0].from).toBeNull();
  });
});

describe('a converted Tacview recording', () => {
  it('names the one missed by its Name, and has range bands of an air battle', () => {
    const rows = tankRows(3).map((r) => {
      const { vehicle: _, ...rest } = r as typeof r & { vehicle?: string };
      return { ...rest, Name: 'F-16C_50', WeaponType: 'Weapon+Missile' };
    });
    const d = datasetOf(rows);
    expect(readNearMisses(d).misses[0].vehicle).toBe('F-16C_50');
    expect(gameOf(d)).toBe('dcs');
    // Past the threshold a share stays 1: those rows do not move it.
    expect(limitsOf('dcs', [{ distance: 40, near: 0.8 }, { distance: 180, near: 1 }, { distance: 190, near: 1 }])).toMatchObject({ near: 50, bands: [1000, 3000, 8000] });
    expect(readNearMisses(datasetOf(tankRows(3))).misses[0].vehicle).not.toBe('F-16C_50');
  });
});

describe('what is drawn, counted and clicked', () => {
  it('are the same rows: the ones that add to the heat, at the places it draws them', () => {
    const d = datasetOf(tankRows(9));
    const set = readNearMisses(d);
    const drawnOf = (filters: ActiveFilter[], rowHi: number): DrawnRows => ({ rowLo: 0, rowHi, filters, teamSign: null, useSign: false, splitMode: 0, splitColumn: null, splitSign: null, splitPositive: [0, 0], splitNegative: [0, 0], lifetime: null, cull: null, clip: null, groundY: null });
    const heat = (count: MissCount) => nearMissHeat(d, { ...useNearMiss.getState(), on: true, count, place: 'shooter', closer: set.limits.far })!;
    nearMissesOf(d);
    const counted = (count: MissCount) => {
      const h = heat(count);
      let last: HeightCounts | undefined;
      const steps = heightSteps({ ...h.view, bounds: { minX: 0, maxX: 1, minY: 0, maxY: 10, minZ: 0, maxZ: 1 } }, drawnOf([h.filter], h.view.count), 1);
      for (let s = steps.next(); ; s = steps.next()) if (s.done) { last = s.value; break; }
      return { n: last.total, key: h.filter.key, places: h.view.pz, rows: h.view.count };
    };
    const shots = counted('shots'), situations = counted('situations');
    expect(shots.n).toBe(9);
    expect(situations.n).toBe(set.situations);
    expect(situations.key).not.toBe(shots.key);
    expect(shots.rows).toBe(9);
    expect(shots.places[0]).toBe(set.misses[0].from![2]);
  });
});

describe('framing the near-miss heat', () => {
  it('goes round the places it draws and no others', () => {
    // Far from the rest of the match: a load's camera shows none of them.
    const d = datasetOf([{ time: 0, event: '', who: 'V', x: 0 }, ...[5000, 5200].map((x, i) => ({ time: 10 + 20 * i, event: 'nearmiss', who: 'V', x, y: 3, other: 'S', missKind: 'beside', missDistance: 0.4, fromX: 1, fromY: 1, fromZ: 1 })), { time: 90, event: 'nearmiss', who: 'V', x: 9000, y: 3, other: 'S', missKind: 'beside', missDistance: 4, fromX: 1, fromY: 1, fromZ: 1 }]);
    const h = heatView(d, readNearMisses(d), { show: 'misses', count: 'situations', place: 'target', bystanders: true });
    let n = 0;
    eachPlace(h, 1, () => n++);
    expect(n).toBe(2);
    expect(heatBox(h, 1)).toMatchObject({ minX: 5000, maxX: 5200, minY: 3, maxY: 3 });
    expect(heatBox(h, 1, 1000)).toMatchObject({ minX: 4600, maxX: 5600, minZ: -500, maxZ: 500 });
    expect(heatBox(h, 0.1)).toBeNull();
  });
});

describe('what is counted', () => {
  const count = (d: ReturnType<typeof datasetOf>, o: Partial<Parameters<typeof heatView>[2]>, closer = Infinity) => {
    const hv = heatView(d, readNearMisses(d), { show: 'misses', count: 'situations', place: 'target', bystanders: true, ...o }, hitSpotsSoon(d));
    const w = hv.view.attrs.find((a) => a.name === hv.weightColumn)!.data;
    const at = hv.view.attrs.find((a) => a.name === hv.distanceColumn)!.data;
    // As the renderer: the rows within the distance filter, each at its place.
    const out = new Map<number, number>();
    for (let r = 0; r < hv.view.count; r++) if (at[r] <= closer && w[r]) out.set(hv.view.px[r], (out.get(hv.view.px[r]) ?? 0) + w[r]);
    return Object.fromEntries(out);
  };
  // A burst of five of which one passed close, the four others far out.
  const burst = (n: number, role = 'target') => [0.3, 1, 1.4, 1.6, 1.8].map((missDistance, i) => ({ time: n + i / 10, event: 'nearmiss', who: 'V', x: 10, other: 'S', burst: n, missKind: missDistance > 1.5 ? 'over' : 'beside', missRole: i ? role : 'target', missDistance, fromX: 900, fromY: 0, fromZ: 0 }));

  it('a burst counts once however few of its shots passed that close, and with the bystanders left out', () => {
    expect(count(datasetOf(burst(1)), {}, 0.5)).toEqual({ 10: 1 });
    expect(count(datasetOf(burst(1)), {})).toEqual({ 10: 1 });
    expect(count(datasetOf(burst(1, 'bystander')), { bystanders: false })).toEqual({ 10: 1 });
    expect(count(datasetOf(burst(1)), {}, 0.2)).toEqual({});
  });

  it('the shares and the sentence say the same of the misses shown', () => {
    const set = readNearMisses(datasetOf([...burst(1), { ...burst(2)[4], missDistance: 0.4 }]));
    const s = summarize(set, filterMisses(set.misses, { hi: 0.5 }));
    // One of the first burst's five, and one alone: half and half.
    expect([s.shares.right + s.shares.left, s.shares.high]).toEqual([0.5, 0.5]);
    expect(countedOf(s, 0.5)).toMatch(/up to 0\.5 m.*2 shots in 2 situations/);
  });

  // World of Warships writes one hit three times: the shell's end on the shooter's row, the damage taken and the damage done.
  const event = (raw: string) => ({ impact: 'hit', hurt: 'damage', damage: 'damage', fire_on: 'damage', blind: 'damage', nearmiss: 'nearmiss' })[raw] ?? 'position';
  const typed = (rows: Parameters<typeof datasetOf>[0]) => {
    const d = datasetOf(rows);
    const raw = d.attrs.find((a) => a.name === 'event')!;
    d.attrs.push({ ...raw, name: 'Event type', categories: raw.categories!.map(event) });
    return d;
  };
  it('a hit counts once, where its target or its shooter was', () => {
    const on = { vehicle: 'ship_a', other: 'V', otherVehicle: 'ship_v', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 };
    const d = typed([
      { time: 0, event: 'position', who: 'V', x: 10 },
      { time: 0, event: 'position', who: 'S', x: 900 },
      ...burst(1),
      { time: 2, event: 'impact', who: 'S', x: 14, ...on },
      { time: 2, event: 'hurt', who: 'V', x: 10, other: 'S', value: 500 },
      { time: 2, event: 'damage', who: 'S', x: 900, other: 'V', value: 500 },
      { time: 2.1, event: 'fire_on', who: 'V', x: 10, other: 'S' },
      // In the water: no hit.
      { time: 2.2, event: 'impact', who: 'S', x: 400 },
    ]);
    expect(count(d, { show: 'underFire' })).toEqual({ 10: 2 });
    expect(count(d, { show: 'underFire', place: 'shooter' })).toEqual({ 900: 2 });
    expect(count(d, { show: 'share' })).toEqual({ 10: 0 });
  });
  it('a flash that blinds is no hit', () => {
    const d = typed([...burst(1), { time: 2, event: 'blind', who: 'V', x: 10, other: 'S' }]);
    expect(count(d, { show: 'underFire' })).toEqual({ 10: 1 });
  });
});
