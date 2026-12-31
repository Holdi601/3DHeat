import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { MotionModel } from '../figures/motion';
import { WeaponLayer } from './weapons';
import { CATALOG } from '../figures/catalog';

/**
 * A close-quarters replay's marks on the level (2026-12-20: an R6 round showed orange clouds and grey balls in its
 * rooms): `impact` rows naming a `markKind` are bullet holes and breach marks, dozens at once - never a burst.
 * An impact row without one (a shell landing) still bursts.
 */
function marks(markKind: (i: number) => string): Dataset {
  const rows = [
    { t: 0, ev: 'position' },
    ...Array.from({ length: 40 }, (_, i) => ({ t: 3 + i * 0.01, ev: 'impact' })),
    { t: 10, ev: 'position' },
  ];
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: 'marks',
    name: 'marks',
    count: n,
    px: Float32Array.from(rows, (_, i) => i * 0.1),
    py: new Float32Array(n).fill(1),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: new Uint32Array(n),
    personLabels: ['op'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: -10, minY: 0, minZ: -10, maxX: 10, maxY: 3, maxZ: 10 },
    timeRange: [0, 10],
    attrs: [cat('event', rows.map((r) => r.ev)), cat('markKind', rows.map((r, i) => (r.ev === 'impact' ? markKind(i) : '')))],
  } as unknown as Dataset;
}

function drawn(d: Dataset, t: number, out = new VertexBuffer()): number {
  const layer = new WeaponLayer();
  const view = { t, session: -1, eye: [0, 20, 20] as [number, number, number], pixelSize: () => 0.001, motion: MotionModel.of(d), kindOfRow: () => null, colorOfPerson: () => [1, 1, 1] as [number, number, number] };
  const live = { cubes: new Float32Array(0), stride: CUBE_STRIDE, count: 0, rows: new Int32Array(0), kinds: [] };
  for (let i = 0; i < 20 && layer.build(d, view, live, out) === 0; i++) out.reset();
  return out.count;
}

describe('marks on the level', () => {
  it('are no bursts where the row names the mark', () => {
    expect(drawn(marks(() => '9890127690'), 3.3)).toBe(0);
  });
  it('an impact without a mark kind still bursts', () => {
    expect(drawn(marks(() => ''), 3.3)).toBeGreaterThan(0);
  });
});

/** Two operators; B dies at 5 s (a `death` row naming A). */
function death(): Dataset {
  const rows = [
    { t: 0, p: 0, ev: 'position', other: '' },
    { t: 0, p: 1, ev: 'position', other: '' },
    { t: 5, p: 1, ev: 'death', other: 'A' },
    { t: 10, p: 0, ev: 'position', other: '' },
    { t: 10, p: 1, ev: 'position', other: '' },
  ];
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: 'death',
    name: 'death',
    count: n,
    px: Float32Array.from(rows, (r) => r.p * 5),
    py: new Float32Array(n).fill(1),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['A', 'B'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: -10, minY: 0, minZ: -10, maxX: 10, maxY: 3, maxZ: 10 },
    timeRange: [0, 10],
    attrs: [cat('event', rows.map((r) => r.ev)), cat('other', rows.map((r) => r.other))],
  } as unknown as Dataset;
}

function drawnAs(d: Dataset, t: number, kind: string | null): number {
  const out = new VertexBuffer();
  const layer = new WeaponLayer();
  const view = { t, session: -1, eye: [0, 20, 20] as [number, number, number], pixelSize: () => 0.001, motion: MotionModel.of(d), kindOfRow: () => kind, colorOfPerson: () => [1, 1, 1] as [number, number, number] };
  const live = { cubes: new Float32Array(0), stride: CUBE_STRIDE, count: 0, rows: new Int32Array(0), kinds: [] };
  for (let i = 0; i < 20 && layer.build(d, view, live, out) === 0; i++) out.reset();
  return out.count;
}

describe('a death', () => {
  const person = Object.keys(CATALOG).find((k) => CATALOG[k].domain === 'person')!;
  const vehicle = Object.keys(CATALOG).find((k) => CATALOG[k].domain === 'ground')!;
  it("of a person on foot is no explosion (2026-12-20: an R6 round's deaths as 7 m fireballs)", () => {
    expect(person).toBeTruthy();
    expect(drawnAs(death(), 6, person)).toBe(0);
  });
  it("of an agent nobody has a figure name for is none either (VALORANT: a fireball over everyone shot)", () => {
    const d = death();
    d.attrs.push({ name: 'agent', kind: 'category', data: Uint32Array.from([0, 1, 1, 0, 1]), min: 0, max: 1, categories: ['Lampwright', 'Heron'] } as AttributeColumn);
    expect(drawnAs(d, 6, null)).toBe(0);
  });
  it("of a vehicle is one", () => {
    expect(drawnAs(death(), 6, vehicle)).toBeGreaterThan(0);
  });
});

describe('a smoke screen', () => {
  // World of Warships' `smoke` rows: a puff each, with its radius (`value`), how long it stood and its screen.
  const screen = (withId: boolean): Dataset => {
    const d = marks(() => 'x');
    const label = d.attrs[0].categories!.push('smoke') - 1;
    (d.attrs[0].data as Uint32Array)[1] = label;
    const col = (name: string, v: number): AttributeColumn => ({ name, kind: 'numeric', data: new Float32Array(d.count).fill(NaN).fill(v, 1, 2), min: 0, max: v }) as unknown as AttributeColumn;
    d.attrs.push(col('value', 15), col('seconds', 80), ...(withId ? [col('smokeId', 7)] : []));
    return d;
  };
  it('stands for as long as its row says', () => {
    expect(drawn(screen(true), 40)).toBeGreaterThan(0);
    expect(drawn(screen(true), 2.9)).toBe(0);
    expect(drawn(screen(true), 83.5)).toBe(0);
  });
  it('is no lasting cloud where the game says none', () => {
    expect(drawn(screen(false), 40)).toBe(0);
  });
});

/** Somebody in their tank; a second into it, the helicopter they left burns on 300 m away (a `hit` row of theirs there), or their tank is hit. */
function burning(x: number): Dataset {
  const rows = [...Array.from({ length: 101 }, (_, i) => ({ t: i * 0.1, x: 5, ev: 'position' })), { t: 5.02, x, ev: 'hit' }].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const labels = ['position', 'hit'];
  return {
    id: `burning ${x}`,
    name: 'burning',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n).fill(1),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: new Uint32Array(n),
    personLabels: ['driver'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: -10, maxX: 400, maxY: 3, maxZ: 10 },
    timeRange: [0, 10],
    attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r.ev)), min: 0, max: 1, categories: labels }],
  } as unknown as Dataset;
}

describe('a hit', () => {
  const middle = (d: Dataset): number => {
    const out = new VertexBuffer();
    drawn(d, 5.3, out);
    let sum = 0;
    for (let v = 0; v < out.count; v++) sum += out.data[v * 7];
    return sum / out.count;
  };
  it('on what somebody left burning flashes there, not on what they drive now', () => {
    expect(middle(burning(305))).toBeCloseTo(305, 0);
    expect(middle(burning(6))).toBeCloseTo(5, 0);
  });
});
