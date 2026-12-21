import { describe, expect, it } from 'vitest';
import type { SliceSettings } from '../state/store';
import { readFileSync } from 'node:fs';
import { CUT_GLSL, cutDrawFor, cutParts, FAR, insideCut, lanes, NO_CUT, solidCut, TRACE_GLSL, TRACE_WGSL } from './draw';
import { followStep, noFollow, type FloorFollow } from './follow';
import { addHeight, closeHeights, countBetween, emptyHeights, heightSteps, mostAt } from './heights';
import { bandOf, dragBand, firstThickness, mostlyIn, step, storeyBand, storeysOfBand, thicker, toBand, toHeight, toStoreys, type Place } from './moves';
import type { Level } from '../render/level';
import { placeOf } from './place';
import { UNDER_FILTER, underFlags, underOf, underSteps } from './under';
import { buildActiveFilters, filterColumnData, rowPasses } from '../render/filterTables';
import type { DrawnRows } from '../render/pick';
import type { Dataset } from '../state/types';
import { floorOfPlace, guessStoreys, nameStoreys, storeyAt, storeysAt } from './storeys';

const slice: SliceSettings = { enabled: false, axis: 'y', center: 0, thickness: 500, outsideOpacity: 0.2, clipHeat: true };
const after = (s: SliceSettings, p: Partial<SliceSettings> | null): SliceSettings => ({ ...s, ...p });

/** People on floors at these heights, over the same ground; `shift` moves each floor's ground aside. */
function house(floors: number[], shift = 0, each = 4000, u = 1) {
  const n = floors.length * each;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const f = i % floors.length;
    px[i] = (rnd() * 20 + f * shift) * u;
    pz[i] = rnd() * 20 * u;
    // One row in ten on the stairs to the next floor, in one corner.
    const stairs = f + 1 < floors.length && rnd() < 0.1 ? rnd() * (floors[f + 1] - floors[f]) : 0;
    if (stairs) {
      px[i] = rnd() * 3 * u;
      pz[i] = rnd() * 3 * u;
    }
    py[i] = (floors[f] + stairs) * u;
    minY = Math.min(minY, py[i]);
    maxY = Math.max(maxY, py[i]);
  }
  return { px, py, pz, count: n, bounds: { minX: 0, maxX: 20 * u, minY, maxY, minZ: 0, maxZ: 20 * u } };
}

const place = (floors: number[], maxY = 12): Place => ({ storeys: storeysAt(floors.map((floor) => ({ floor })), 1), minY: floors.length ? floors[0] - 0.5 : 0, maxY, unitsPerMetre: 1 });

describe('the storeys of a place', () => {
  it('finds floors that lie over each other from the data alone, in metres and in inches', () => {
    for (const u of [1, 39.37]) {
      const s = guessStoreys(house([-3, 0.2, 3.4], 0, 4000, u), u);
      expect(s).toHaveLength(3);
      // Each floor just under its feet: everyone on it is on it.
      [-3, 0.2, 3.4].forEach((y, k) => {
        expect(s[k].floor).toBeLessThan(y * u);
        expect(s[k].floor).toBeGreaterThan((y - 1) * u);
        expect(storeyAt(s, y * u)).toBe(k);
      });
      expect(s.every((x) => x.guessed)).toBe(true);
      // The map is cut over a standing head and under the next floor.
      expect(s[1].mapTop).toBeGreaterThan((0.2 + 1.7) * u);
      expect(s[1].mapTop).toBeLessThan(s[2].floor);
    }
  });

  it('makes none of open ground: heights beside each other are no storeys', () => {
    expect(guessStoreys(house([0, 4, 8], 25), 1)).toEqual([]);
    expect(guessStoreys(house([0]), 1)).toEqual([]);
  });

  it('takes a landing beside the floor below for a part of it', () => {
    // The landing (1) is beside the ground floor; the upper floor lies over both.
    const a = house([0, 6], 0);
    const b = house([2.8], 0, 1500);
    for (let i = 0; i < b.count; i++) b.px[i] += 21;
    const c = house([6], 0, 1500);
    for (let i = 0; i < c.count; i++) c.px[i] += 21;
    const join = (k: 'px' | 'py' | 'pz') => Float32Array.of(...a[k], ...b[k], ...c[k]);
    const d = { px: join('px'), py: join('py'), pz: join('pz'), count: a.count + b.count + c.count, bounds: { ...a.bounds, maxX: 41, maxY: 6 } };
    const s = guessStoreys(d, 1);
    expect(s).toHaveLength(2);
    expect(storeyAt(s, 2.8)).toBe(0);
    // Cut over the landing's heads, not the ground floor's.
    expect(s[0].mapTop).toBeGreaterThan(2.8 + 1.7);
  });

  it("takes the game's own names where its places say them", () => {
    expect(floorOfPlace('B Church')).toBe('B');
    expect(floorOfPlace('1F Kitchen')).toBe('1');
    expect(floorOfPlace('Bombsite B')).toBeNull();
    expect(floorOfPlace('EXT Roof')).toBeNull();
    const d = house([-3, 0.2, 3.4, 7]);
    const s = guessStoreys(d, 1);
    const places = ['B Church', '1F Bar', '2F Gym', 'EXT Roof'];
    const col = Float32Array.from({ length: d.count }, (_, i) => i % 4);
    const named = nameStoreys(s, d, col, places);
    expect(named.map((x) => x.short)).toEqual(['B', '1', '2', 'R']);
    expect(named.every((x) => !x.guessed)).toBe(true);
    // With them inside is told from outside; a roof that is a storey is one, and nothing tells where the floors are guessed.
    const table = (names: string[]) => ({ ...d, attrs: [{ name: 'place', kind: 'category', data: col, categories: names }] }) as unknown as Dataset;
    const told = placeOf({ ...table(['B Church', '1F Bar', '2F Gym', 'EXT Yard']), py: d.py.slice() } as Dataset, null, 1)!;
    expect([0, 1, 2, 3].map((r) => told.outside!(r))).toEqual([false, false, false, true]);
    expect(placeOf({ ...table(places), py: d.py.slice() } as Dataset, null, 1)!.outside!(3)).toBe(false);
    expect(placeOf({ ...table(['Lobby', 'Yard', 'Heaven', 'Roof']), py: d.py.slice() } as Dataset, null, 1)!.outside).toBeNull();
    // A Rainbow Six match calls the column by the game's own word.
    const called = { ...table(places), py: d.py.slice() } as Dataset;
    (called.attrs[0] as { name: string }).name = 'callout';
    expect(placeOf(called, null, 1)!.storeys.map((x) => x.short)).toEqual(['B', '1', '2', 'R']);
    // Nor do two storeys the game calls the same.
    expect(nameStoreys(s, d, col, ['B Church', '1F Bar', '1F Gallery', 'EXT Roof'])).toBe(s);
    // Places without floors in their names leave the guess as it was.
    expect(nameStoreys(s, d, col, ['Lobby', 'Yard', 'Heaven', 'Roof'])).toBe(s);
  });
});

describe('the counts of a cut', () => {
  const h = emptyHeights(0, 10, 1);
  for (let i = 0; i < 1000; i++) addHeight(h, i / 100);
  closeHeights(h);
  it('are sums over the heights, and the parts make the whole', () => {
    expect(h.total).toBe(1000);
    expect(countBetween(h, -5, 20)).toBe(1000);
    expect(countBetween(h, 0, 5)).toBeCloseTo(500, -1);
    expect(countBetween(h, 0, 3.1) + countBetween(h, 3.1, 11)).toBe(1000);
    expect(countBetween(h, 5, 5)).toBe(0);
    // A bin the cut goes through counts by its share: 25 rows in a quarter of a metre.
    expect(countBetween(h, 0, 0.2)).toBe(20);
  });

  it('know where most stand on a floor: a box is drawn there, not at the floor\'s lowest feet', () => {
    const f = emptyHeights(0, 10, 1);
    for (const [y, n] of [[1, 5], [2, 90], [6, 200]]) for (let i = 0; i < n; i++) addHeight(f, y);
    closeHeights(f);
    expect(Math.abs(mostAt(f, 0.5, 5)! - 2)).toBeLessThanOrEqual(f.bin);
    expect(mostAt(f, 3, 4)).toBeNull();
  });

  it('count what the cut takes away too: its own cut is left aside', () => {
    const d = { ...house([0, 3]), attrs: [], teamLabels: [] } as unknown as Dataset;
    const drawn = { rowLo: 0, rowHi: d.count, filters: [], teamSign: null, useSign: false, splitMode: 0, splitColumn: null, splitSign: null, splitPositive: [0, 0], splitNegative: [0, 0], lifetime: null, cull: null, clip: lanes({ maxY: 2 }), groundY: null } as unknown as DrawnRows;
    const g = heightSteps(d, drawn, 1);
    let r = g.next();
    while (!r.done) r = g.next();
    expect(r.value.total).toBe(d.count);
    expect(countBetween(r.value, 2.5, 4)).toBeGreaterThan(d.count * 0.4);
  });
});

describe('the moves of the cut', () => {
  const p = place([-3, 0, 3]);

  it('steps from everything over the top storey to the lowest and stops, and back up to everything', () => {
    let s = slice;
    const seen: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      const r = step(p, s, -1);
      s = after(s, r.patch);
      seen.push(r.end ? 'end' : String(storeysOfBand(p, bandOf(s))![0]));
    }
    expect(seen).toEqual(['2', '1', '0', 'end']);
    for (let i = 0; i < 3; i++) s = after(s, step(p, s, 1).patch);
    expect(s.enabled).toBe(false);
    expect(step(p, s, 1).patch).toBeNull();
  });

  it('keeps the thickness of a band over two storeys, and gets thicker and thinner by a storey', () => {
    const two = after(slice, toStoreys(p, 1, 2));
    expect(storeysOfBand(p, bandOf(two))).toEqual([1, 2]);
    expect(storeysOfBand(p, bandOf(after(two, step(p, two, -1).patch)))).toEqual([0, 1]);
    const one = after(slice, toStoreys(p, 1));
    expect(storeysOfBand(p, bandOf(after(one, thicker(p, one, 1))))).toEqual([1, 2]);
    expect(storeysOfBand(p, bandOf(after(two, thicker(p, two, -1))))).toEqual([1, 1]);
    expect(thicker(p, one, -1)).toBeNull();
    expect(thicker(p, slice, 1)).toBeNull();
  });

  it('snaps a free band to the storey it mostly lies in', () => {
    const free = after(slice, toBand({ lo: 1, hi: 4 }));
    expect(storeysOfBand(p, bandOf(free))).toBeNull();
    expect(storeysOfBand(p, bandOf(after(free, step(p, free, -1).patch)))).toEqual([1, 1]);
  });

  it('moves by its own thickness where there are no storeys', () => {
    const open = place([], 100);
    expect(firstThickness(open)).toBe(10);
    let s = after(slice, step(open, slice, -1).patch);
    expect(bandOf(s)).toEqual({ lo: 90, hi: 100 });
    s = after(s, step(open, s, -1).patch);
    expect(bandOf(s)).toEqual({ lo: 80, hi: 90 });
    s = after(s, step(open, s, 1).patch);
    s = after(s, step(open, s, 1).patch);
    expect(s.enabled).toBe(false);
  });

  it('drags an edge no further than the other one, and the whole band no further than the ruler', () => {
    const b = { lo: 2, hi: 4 };
    const at = (x: Partial<SliceSettings>) => bandOf(after(slice, x))!;
    expect(at(dragBand(p, b, 'lo', 5)).lo).toBeCloseTo(3.5);
    expect(at(dragBand(p, b, 'hi', -5)).hi).toBeCloseTo(2.5);
    expect(at(dragBand(p, b, 'all', 100))).toEqual({ lo: 10, hi: 12 });
    // A drag by hand is a free band: the map is cut where the band ends.
    expect(dragBand(p, b, 'all', 1).mapTop).toBeNull();
  });

  it('cuts to a height: its storey, else a band around it', () => {
    expect(storeysOfBand(p, bandOf(after(slice, toHeight(p, 3.4))))).toEqual([2, 2]);
    const b = bandOf(after(slice, toHeight(place([], 100), 50)))!;
    expect(b).toEqual({ lo: 45, hi: 55 });
  });

  it('gives the lowest and the top storey everything under and over them', () => {
    expect(storeyBand(p, 0).lo).toBeLessThan(p.minY);
    expect(storeyBand(p, 2).hi).toBeGreaterThan(p.maxY);
  });
});

describe('a free band between storeys', () => {
  it('belongs to the storey most of it lies in, not the one its middle is in', () => {
    // A low storey between two high ones: the middle is in it, most of the band above.
    const p: Place = { storeys: storeysAt([{ floor: 0 }, { floor: 4 }, { floor: 5 }], 1), minY: 0, maxY: 12, unitsPerMetre: 1 };
    expect(storeyAt(p.storeys, 4.9)).toBe(1);
    expect(mostlyIn(p, { lo: 2.6, hi: 7.2 })).toBe(2);
  });
});

describe('the cut as it is drawn', () => {
  const p = place([-3, 0, 3]);

  it('takes the map and the data together, the map under the ceiling and the data to the next floor', () => {
    const c = cutDrawFor(after(slice, toStoreys(p, 1)), null)!;
    expect(insideCut(c.data, 0, 2.9, 0)).toBe(true);
    expect(insideCut(c.level, 0, 2.9, 0)).toBe(false);
    expect(insideCut(c.level, 0, 2, 0)).toBe(true);
    for (const y of [-0.5, 3.2]) {
      expect(insideCut(c.data, 0, y, 0)).toBe(false);
      expect(insideCut(c.level, 0, y, 0)).toBe(false);
    }
    // A trace of the map is left, never of the data: what is not counted is not drawn.
    expect(c.level![3]).toBeCloseTo(0.2);
    expect(c.data![3]).toBe(0);
    // A line where it goes through the walls; none for the classic panel's slab or an open roof.
    expect(c.level![7]).toBe(-1);
    expect(cutDrawFor({ ...slice, enabled: true }, null)!.level![7]).toBe(0);
    expect(cutDrawFor(slice, 3)!.level![7]).toBe(0);
  });

  it('takes one of them where the other is to stay', () => {
    const s = after(slice, toStoreys(p, 1));
    expect(cutDrawFor({ ...s, clipHeat: false }, null)!.data).toBeNull();
    expect(cutDrawFor({ ...s, clipLevel: false }, null)!.level).toBeNull();
    expect(cutDrawFor({ ...s, clipLevel: false, clipHeat: false }, null)).toBeNull();
  });

  it('opens a slice saved before there were storeys as it was', () => {
    const c = cutDrawFor({ enabled: true, axis: 'x', center: 10, thickness: 4, outsideOpacity: 0.3, clipHeat: true }, 99)!;
    for (const side of [c.level, c.data]) {
      expect(insideCut(side, 8.1, 1e6, -1e6)).toBe(true);
      expect(insideCut(side, 7.9, 0, 0)).toBe(false);
      expect(insideCut(side, 12.1, 0, 0)).toBe(false);
    }
  });

  it('takes over from a saved view or a session which parts it has, and those it has not', () => {
    // A storey cut here, then a view from before there were storeys: its slab as it was, not under this ceiling.
    const here = after(slice, toStoreys(p, 1));
    const old = { enabled: true, axis: 'y' as const, center: 5, thickness: 4, outsideOpacity: 0, clipHeat: true };
    const s = { ...here, ...cutParts(old), ...old };
    expect(cutDrawFor(s, null)!.level![5]).toBe(7);
    // Through JSON a storey's cut stays one, and "map only" stays that.
    const sent = JSON.parse(JSON.stringify({ ...here, clipLevel: false }));
    expect({ ...slice, ...sent, ...cutParts(sent) }).toMatchObject({ clipLevel: false, mapTop: here.mapTop });
    expect(cutParts({ clipLevel: 'no', mapTop: 'x', under: 1 })).toEqual({ clipLevel: undefined, mapTop: undefined, under: undefined });
    expect(cutParts(null).mapTop).toBeUndefined();
  });

  it('is the open roof where the viewer cut nothing: the level alone', () => {
    const c = cutDrawFor(slice, 12)!;
    expect(insideCut(c.level, 0, 12.5, 0)).toBe(false);
    expect(insideCut(c.level, 0, -1e9, 0)).toBe(true);
    expect(c.data).toBeNull();
    expect(cutDrawFor(slice, null)).toBeNull();
    expect(cutDrawFor(slice, NaN)).toBeNull();
    // The viewer's own takes its place.
    expect(cutDrawFor(after(slice, toStoreys(p, 0)), 12)!.data).not.toBeNull();
  });

  it('passes everything with nothing cut, and cuts along a slab on the ground', () => {
    expect(insideCut(NO_CUT, 1e9, -1e9, 1e9)).toBe(true);
    const c = lanes({});
    c.set([1, 0.6, 0.8, -1, 1], 7);
    expect(insideCut(c, 0.5, 50, 0.7)).toBe(true);
    expect(insideCut(c, 1.2, 50, 1.6)).toBe(false);
    expect(FAR).toBeLessThan(3.4e38);
  });
});

describe('follow my floor', () => {
  const list = storeysAt([{ floor: -3 }, { floor: 0 }, { floor: 3 }], 1);
  const run = (ys: [number, number][], from: FloorFollow = noFollow()) => {
    const out: string[] = [];
    let f = from;
    for (const [t, y] of ys) {
      const r = followStep(f, list, y, t, 1);
      f = r.state;
      if (r.changed) out.push(`${t.toFixed(1)}:${f.at}${r.jumped ? ' jump' : ''}`);
    }
    return out;
  };
  const walk = (from: number, to: number, t0: number, s: number): [number, number][] =>
    Array.from({ length: Math.round(s * 10) + 1 }, (_, i) => [t0 + i / 10, from + ((to - from) * i) / (s * 10)] as [number, number]);

  it('goes along once near the top of the stairs, and once well down them', () => {
    expect(run([...walk(0.2, 3.2, 0, 3), ...walk(3.2, 3.2, 3.1, 1)])).toEqual(['0.0:1 jump', '3.0:2']);
    const down = run([...walk(3.2, 0.2, 0, 3), ...walk(0.2, 0.2, 3.1, 1)]);
    expect(down).toHaveLength(2);
    expect(parseFloat(down[1])).toBeGreaterThan(1.4);
    expect(parseFloat(down[1])).toBeLessThan(2.2);
  });

  it('never flicks on a landing or in a jump', () => {
    // Up and down between the two marks on the stairs.
    const stairs = Array.from({ length: 100 }, (_, i) => [i / 10, 2.1 + 0.5 * Math.sin(i)] as [number, number]);
    expect(run([[0, 0.2], ...stairs])).toHaveLength(1);
    // A jump that reaches the upper floor's height for 0.2 s.
    expect(run([[0, 0.2], [0.1, 1], [0.2, 2.9], [0.3, 2.9], [0.4, 1], [0.5, 0.2], [1, 0.2]])).toHaveLength(1);
  });

  it('takes a fall through a hatch as one change', () => {
    expect(run([[0, 3.2], ...walk(3.2, -2.8, 0.1, 0.8), ...walk(-2.8, -2.8, 1, 1)])).toEqual(['0.0:2 jump', '0.8:0']);
  });

  it('opens a second after they left the house, whatever their height, and not for a step out of the door', () => {
    const steps = (outside: (t: number) => boolean, y = () => 3.2) => {
      const said: string[] = [];
      let f = noFollow();
      for (let i = 0; i <= 60; i++) {
        const r = followStep(f, list, y(), i / 10, 1, outside(i / 10));
        f = r.state;
        if (r.changed) said.push(`${(i / 10).toFixed(1)}:${f.out ? 'out' : f.at}`);
      }
      return said;
    };
    expect(steps((t) => t >= 1 && t < 1.8)).toEqual(['0.0:2']);
    // On a slope as high as the upper floor; in again on it.
    expect(steps((t) => t >= 1 && t < 4)).toEqual(['0.0:2', '2.0:out', '4.4:2']);
    expect(steps(() => true)).toEqual(['0.0:out']);
  });

  it('takes a jump in time at once', () => {
    expect(run([[0, 0.2], [0.1, 0.2], [50, 3.4], [10, -2.5]])).toEqual(['0.0:1 jump', '50.0:2 jump', '10.0:0 jump']);
  });
});

describe('under the ground', () => {
  /** A hill 20 m high in the middle of flat land, a corner a metre. */
  const N = 61;
  const hill = (x: number, z: number) => 20 * Math.max(0, 1 - Math.hypot(x - 30, z - 30) / 25);
  const vertices = new Float32Array(N * N * 6);
  const idx: number[] = [];
  for (let z = 0; z < N; z++)
    for (let x = 0; x < N; x++) {
      vertices.set([x, hill(x, z), z, 0, 1, 0], (z * N + x) * 6);
      if (x && z) idx.push(z * N + x, z * N + x - 1, (z - 1) * N + x, (z - 1) * N + x, z * N + x - 1, (z - 1) * N + x - 1);
    }
  const level = { kind: 'model', vertices, indices: Uint32Array.from(idx), bounds: {} } as unknown as Level;
  /** Half of them in a tunnel through the hill at its foot, half walking over it. */
  const rows = (tunnel: boolean, n = 4000, one = 2) => {
    const px = Float32Array.from({ length: n }, (_, i) => 6 + (i % 97) * 0.5);
    const pz = new Float32Array(n).fill(30);
    const py = Float32Array.from({ length: n }, (_, i) => (tunnel && i % one === 1 ? 0.1 : hill(px[i], 30) + 0.1));
    return { id: 'd', px, py, pz, count: n, attrs: [], teamLabels: [], bounds: { minX: 0, maxX: 60, minZ: 0, maxZ: 60, minY: 0, maxY: 21 } } as unknown as Dataset;
  };
  const all = <T,>(g: Generator<unknown, T, void>): T => {
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
    }
  };

  it('is what lies in the tunnel, though its height is the open land\'s', () => {
    const d = rows(true);
    const u = all(underSteps(d, level, 1))!;
    expect(u.share).toBeGreaterThan(0.3);
    expect(u.at(30, 0.1, 30)).toBe(true);
    expect(u.at(2, 0.1, 30)).toBe(false);
    expect(u.at(30, 20.1, 30)).toBe(false);
    // The level is cut over the tunnel's heads.
    expect(u.top).toBeCloseTo(2.3);
    expect(underOf(d)).toBe(u);
    // The heat takes it as a filter's column: none before it is worked out, then a flag a row.
    expect(filterColumnData(d, UNDER_FILTER.column)).toBeNull();
    const flags = all(underFlags(d, u));
    expect(filterColumnData(d, UNDER_FILTER.column)).toBe(flags);
    for (let i = 0; i < d.count; i += 7) expect(rowPasses([UNDER_FILTER], [flags], i)).toBe(u.at(d.px[i], d.py[i], d.pz[i]));
    expect(buildActiveFilters(d, [])).toEqual([]);
  });

  it('is offered only where something lies there', () => {
    expect(all(underSteps(rows(false), level, 1))).toBeNull();
    expect(all(underSteps(rows(true), null, 1))).toBeNull();
    // A few rows fallen through the ground are an error in the data, not a tunnel.
    expect(all(underSteps(rows(true, 90_000, 1000), level, 1))).toBeNull();
  });

  it('is the first step down on open ground, then the heights from the top', () => {
    const p: Place = { ...place([], 100), under: true };
    let s = after(slice, step(p, slice, -1).patch);
    expect(s.under).toBe(true);
    expect(bandOf(s)).toBeNull();
    expect(after(s, step(p, s, 1).patch).enabled).toBe(false);
    s = after(s, step(p, s, -1).patch);
    expect(s.under).toBeUndefined();
    expect(bandOf(s)).toEqual({ lo: 90, hi: 100 });
  });

  it('is drawn once its rows are known, the level cut over them', () => {
    const s = { ...slice, enabled: true, under: true };
    expect(cutDrawFor(s, 50)).toBeNull();
    const c = cutDrawFor(s, 50, 2.3)!;
    expect(insideCut(c.level, 0, 2, 0)).toBe(true);
    expect(insideCut(c.level, 0, 2.5, 0)).toBe(false);
  });
});

describe('the place of a data set', () => {
  it('spans its rows but for the strays, and keeps what it found', () => {
    const h = house([-3, 0.2, 3.4]);
    h.py[17] = 900;
    const d = { ...h, attrs: [], bounds: { ...h.bounds, maxY: 900 } } as unknown as Dataset;
    const p = placeOf(d, null, 1)!;
    expect(p.maxY).toBeLessThan(10);
    expect(p.minY).toBeLessThanOrEqual(-3);
    expect(p.storeys).toHaveLength(3);
    expect(placeOf(d, null, 1)).toBe(p);
    expect(placeOf(null, null, 1)).toBeNull();
  });
});

describe('the trace of what is cut away', () => {
  it('hides nothing that stands behind it: depth takes the cut with nothing left outside', () => {
    const trace = lanes({ minY: 1, maxY: 4, outside: 0.2 });
    const solid = solidCut(trace)!;
    expect([solid[3], solid[1], solid[5]]).toEqual([0, 1, 4]);
    expect(trace[3]).toBeCloseTo(0.2);
    // The same one again: a picture is not made anew for it.
    expect(solidCut(trace)).toBe(solid);
    const hard = lanes({ minY: 1 });
    expect([solidCut(hard), solidCut(null)]).toEqual([hard, null]);
  });

  it('cuts nothing in a WebGL2 program nobody told of a cut: its uniforms are zeros', () => {
    expect(CUT_GLSL).toMatch(/if \(uCutHi\.x <= uCutLo\.x\) return false;[\s\S]*lessThan/);
  });

  it('is the same share of a wall drawn solid, however many stand behind one another', () => {
    // The test both renderers make (`TRACE_WGSL`, `TRACE_GLSL`), as numbers.
    const light = (x: number, y: number, left: number) => {
      const n = Math.ceil(left * 4 - 0.001);
      const [a, b] = [x & 1, y & 1];
      return 2 * (a ^ b) + b < n ? Math.min(1, (left * 4) / Math.max(n, 1)) : 0;
    };
    for (const left of [0.05, 0.18, 0.5, 0.6, 1]) {
      const all = [0, 1, 2, 3].map((k) => light(k & 1, k >> 1, left));
      expect(all.reduce((a, b) => a + b) / 4).toBeCloseTo(left);
    }
    expect([0, 1, 2, 3].map((k) => light(k & 1, k >> 1, 0))).toEqual([0, 0, 0, 0]);
    for (const text of [TRACE_WGSL, TRACE_GLSL]) for (const part of ['ceil(left * 4.0 - 0.001)', '2u * (q.x ^ q.y) + q.y) < n', 'min(1.0, left * 4.0 / max(n, 1.0))']) expect(text).toContain(part);
  });

  it('is never drawn as if it were whole: the passes without blending leave pixels out', () => {
    const mesh = (file: string) => readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    expect(mesh('src/render/webgpu/shaders.ts')).toContain('if (u.cfg.z >= 0.999 && fade < 1.0) { trace = traceLight(in.pos.xy, fade); if (trace <= 0.0) { discard; } fade = 1.0; }');
    expect(mesh('src/render/webgl2/shaders.ts')).toContain('if (uOpacity < 0.999) cutFade = uCutLo.w; else { trace = traceLight(gl_FragCoord.xy, uCutLo.w); if (trace <= 0.0) discard; }');
  });
});
