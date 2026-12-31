import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { MotionModel } from '../figures/motion';
import { eventsSteps, gunClassOf, shotPoint, WeaponLayer } from './weapons';

/**
 * A ship's main-gun salvo (World of Warships, 2026-12: shells drawn as short streaks going nearly straight up read
 * as anti-aircraft fire, "incoherent"): each shell flies from its gun to its own impact (by the `shot` id) in the
 * time the impact says, on the arc gravity gives a shell that long in the air, with a faint arc behind it; secondary
 * and anti-aircraft fire are drawn thinner and paler, so they do not drown the main guns.
 */

function ship(gun: string): Dataset {
  // A ship standing at the origin; a salvo of two at 0 s landing 15 km off at 10 s.
  const rows = [
    { t: 0, x: 0, z: 0, ev: 'position', shot: NaN },
    { t: 0, x: 0, z: 0, ev: 'shot', shot: 7 },
    { t: 0, x: 2, z: 0, ev: 'shot', shot: 8 },
    { t: 5, x: 0, z: 0, ev: 'position', shot: NaN },
    { t: 10, x: 15000, z: 0, ev: 'impact', shot: 7 },
    { t: 10, x: 15000, z: 30, ev: 'impact', shot: 8 },
    { t: 20, x: 0, z: 0, ev: 'position', shot: NaN },
  ];
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: `salvo-${gun}`,
    name: 'salvo',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.z),
    time: Float32Array.from(rows, (r) => r.t),
    personId: new Uint32Array(n),
    personLabels: ['ship'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: new Float32Array(n).fill(Math.PI / 2),
    pitch: new Float32Array(n).fill(0.3),
    bounds: { minX: -1e5, minY: 0, minZ: -1e5, maxX: 1e5, maxY: 1e4, maxZ: 1e5 },
    timeRange: [0, 20],
    attrs: [
      cat('event', rows.map((r) => r.ev)),
      cat('gun', rows.map((r) => (r.ev === 'shot' ? gun : ''))),
      { name: 'shot', kind: 'number', data: Float32Array.from(rows, (r) => r.shot), min: 0, max: 8 } as AttributeColumn,
    ],
  } as unknown as Dataset;
}

function draw(d: Dataset, t: number): VertexBuffer {
  const out = new VertexBuffer();
  const layer = new WeaponLayer();
  const view = { t, session: -1, eye: [7500, 3000, -5000] as [number, number, number], pixelSize: () => 1, motion: MotionModel.of(d), kindOfRow: () => null, colorOfPerson: () => [1, 1, 1] as [number, number, number] };
  const live = { cubes: new Float32Array(0), stride: CUBE_STRIDE, count: 0, rows: new Int32Array(0), kinds: [] };
  // The events are worked out in slices: the first frames may draw nothing yet.
  for (let i = 0; i < 20 && layer.build(d, view, live, out) === 0; i++) out.reset();
  return out;
}

function highest(b: VertexBuffer): number {
  let y = -Infinity;
  for (let i = 0; i < b.count; i++) y = Math.max(y, b.data[i * 7 + 1]);
  return y;
}

describe('a salvo', () => {
  it("names what fired from the data's words", () => {
    expect(['main battery', 'Main', 'artillery'].map(gunClassOf)).toEqual(['main', 'main', 'main']);
    expect(['secondary', 'ATBA', 'sec'].map(gunClassOf)).toEqual(['secondary', 'secondary', 'secondary']);
    expect(['AA', 'anti-aircraft', 'flak'].map(gunClassOf)).toEqual(['aa', 'aa', 'aa']);
    expect(gunClassOf('torpedo tube')).toBe('torpedo');
    expect(gunClassOf('')).toBe('');
  });

  it('rises on the arc its flight time gives and comes down at the impact', () => {
    const s = { o: [0, 0, 0] as [number, number, number], dir: [1, 0, 0] as [number, number, number], range: 15000, arc: (9.81 * 100) / 8 };
    expect(shotPoint(s, 0)[1]).toBe(0);
    expect(shotPoint(s, 7500)[1]).toBeCloseTo(122.6, 0);
    expect(shotPoint(s, 15000)).toEqual([15000, 0, 0]);
  });

  it('flies each shell from its gun to its own impact in the time the impact says, high midway', () => {
    const d = ship('main battery');
    const mid = draw(d, 5);
    expect(mid.count).toBeGreaterThan(0);
    // Halfway in time is halfway along and at the top of the arc (some 120 m): not near the water, not straight up.
    expect(highest(mid)).toBeGreaterThan(100);
    expect(highest(mid)).toBeLessThan(140);
    let xs = 0;
    for (let i = 0; i < mid.count; i++) xs = Math.max(xs, mid.data[i * 7]);
    expect(xs).toBeGreaterThan(7000);
    expect(xs).toBeLessThan(8000);
    // Landed: nothing in flight after the impact.
    const after = draw(d, 10.8);
    let flying = 0;
    for (let i = 0; i < after.count; i++) if (after.data[i * 7 + 1] > 20) flying++;
    expect(flying).toBe(0);
  });

  it('takes the gun from the weapon where the ammunition only says AP or HE, and a gunfire row as no round (World of Warships)', () => {
    const base = ship('main battery');
    const n = base.count;
    const cat = (name: string, values: string[]): AttributeColumn => {
      const labels = [...new Set(values)];
      return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
    };
    const ev = base.attrs[0];
    const events = Array.from(ev.data as Uint32Array, (v) => ev.categories![v]);
    const gun = (weapon: string, name: string, more: string[] = events): Dataset => ({
      ...base,
      id: name,
      attrs: [cat('event', more), cat('ammoType', more.map((e) => (e === 'shot' ? 'AP' : ''))), cat('weapon', more.map((e) => (e === 'shot' || e === 'gunfire' ? weapon : ''))), base.attrs[2], { name: 'gunId', kind: 'number', data: new Float32Array(n), min: 0, max: 0 } as AttributeColumn],
    });
    const main = draw(base, 5);
    expect(draw(gun('main_gun', 'wows-main'), 5).count).toBe(main.count);
    expect(draw(gun('secondary_gun', 'wows-sec'), 5).count).toBeLessThan(main.count);
    // The row at 5 s as the gun that fired: nothing flies from it, along the ship's nose or anywhere.
    const fired = events.map((e, i) => (e === 'position' && base.time![i] === 5 ? 'gunfire' : e));
    expect(fired).toContain('gunfire');
    expect(draw(gun('main_gun', 'wows-fired', fired), 5.5).count).toBe(draw(gun('main_gun', 'wows-main'), 5.5).count);
  });

  it('draws secondary and anti-aircraft rounds thinner and paler than the main guns', () => {
    const main = draw(ship('main battery'), 5);
    const aa = draw(ship('AA'), 5);
    const alpha = (b: VertexBuffer) => {
      let a = 0;
      for (let i = 0; i < b.count; i++) a = Math.max(a, b.data[i * 7 + 6]);
      return a;
    };
    expect(alpha(aa)).toBeLessThan(alpha(main));
    // The main guns' arc is drawn behind the shell: more of it.
    expect(main.count).toBeGreaterThan(aa.count);
  });

  it("flies a shell with no impact of its own to its aim point (heat3d-wows 0.11 toX/Y/Z), at its muzzle speed, on its arc", () => {
    const n = 3;
    const cat = (name: string, values: string[]): AttributeColumn => {
      const labels = [...new Set(values)];
      return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
    };
    const num = (name: string, v: number[]) => ({ name, kind: 'number', data: Float32Array.from(v), min: 0, max: 1 }) as AttributeColumn;
    const d = {
      id: 'aimed', name: 'aimed', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
      time: Float32Array.from([0, 0, 30]), personId: new Uint32Array(n), personLabels: ['ship'], personShared: null, sessionId: null, lifetime: null,
      yaw: new Float32Array(n).fill(1), pitch: new Float32Array(n).fill(0.2),
      bounds: { minX: -1e5, minY: 0, minZ: -1e5, maxX: 1e5, maxY: 1e4, maxZ: 1e5 }, timeRange: [0, 30],
      attrs: [cat('event', ['position', 'shot', 'position']), cat('weapon', ['', 'main_gun', '']), num('value', [NaN, 900, NaN]), num('toX', [NaN, 9000, NaN]), num('toY', [NaN, 0, NaN]), num('toZ', [NaN, 0, NaN])],
    } as unknown as Dataset;
    // 9 km at 900 m/s: 10 s in the air; halfway at 5 s, at the top of the arc (g 10^2 / 8, about 123 m).
    const mid = draw(d, 5);
    expect(highest(mid)).toBeGreaterThan(100);
    expect(highest(mid)).toBeLessThan(140);
    let xs = 0;
    for (let i = 0; i < mid.count; i++) xs = Math.max(xs, mid.data[i * 7]);
    expect(xs).toBeGreaterThan(4000);
    expect(xs).toBeLessThan(5000);
  });
});

// Worked out once for a whole load, while the motion model is of the match played only: the rows say who was there.
it('credits a hit to the one of two players of a name who was there', () => {
  const rows = [
    { t: 0, p: 0, ev: 'position', other: '' },
    { t: 5, p: 0, ev: 'position', other: '' },
    { t: 0, p: 2, ev: 'position', other: '' },
    { t: 10, p: 1, ev: 'position', other: '' },
    { t: 3, p: 2, ev: 'hit', other: 'Kato' },
    { t: 15, p: 2, ev: 'hit', other: 'Kato' },
    { t: 20, p: 1, ev: 'position', other: '' },
  ].sort((a, b) => a.t - b.t);
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  const d = {
    ...ship('main'),
    id: 'kato',
    count: rows.length,
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['Kato', 'Kato #2', 'Mori'],
    attrs: [cat('event', rows.map((r) => r.ev)), cat('other', rows.map((r) => r.other))],
  } as unknown as Dataset;
  const g = eventsSteps(d, 1, () => null);
  let r = g.next();
  while (!r.done) r = g.next();
  expect(r.value.struck.map((h) => [h.t, h.victim, h.attacker])).toEqual([
    [3, 2, 0],
    [15, 2, 1],
  ]);
});
