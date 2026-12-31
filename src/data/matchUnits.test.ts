import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { FireLayer, type FirePose } from '../figures/fires';
import { VertexBuffer } from '../race/geometry';
import { dropsFalling, dropsOf } from './drops';
import { burningAt, burningCount, burningOn, firesOf } from './fires';
import { Dictionary } from './growable';
import { splitSecondBodies } from './objectTracks';
import { planeEnds, planesAt } from './squadrons';
import { unitsOutAt } from './unitGroups';

/**
 * Two battles loaded together, both from second 0. Marrowind sails in both and sends a squadron out in both; the
 * names of the squadrons are the same.
 */
interface Row {
  m: number;
  t: number;
  p: number;
  event?: string;
  kind?: string;
  type?: string;
  value?: number;
  ammo?: string;
  seconds?: number;
}
const LABELS = ['Marrowind', 'Marrowind · fighter 1'];
const plane = { p: 1, kind: 'aircraft', type: 'fighter' };
const ROWS: Row[] = [
  ...Array.from({ length: 61 }, (_, t) => [{ m: 0, t, p: 0 }, { m: 1, t: t + 0.25, p: 0 }]).flat(),
  // The first battle: afire from 10 to 50, nine planes out from 5 to 30, two of them lost at 20, a bomb at 40.
  { m: 0, t: 10, p: 0, event: 'fire_on' }, { m: 0, t: 50, p: 0, event: 'fire_off' },
  { m: 0, t: 5, event: 'unit_start', value: 9, ...plane }, { m: 0, t: 20, event: 'plane_lost', value: 2, ...plane }, { m: 0, t: 30, event: 'unit', ...plane },
  { m: 0, t: 40, p: 0, event: 'drop', ammo: 'bomb', seconds: 5 },
  // The second: afire from 20 to its end, four planes out from 15 to 45, one lost at 40.
  { m: 1, t: 20, p: 0, event: 'fire_on' },
  { m: 1, t: 15, event: 'unit_start', value: 4, ...plane }, { m: 1, t: 40, event: 'plane_lost', value: 1, ...plane }, { m: 1, t: 45, event: 'unit', ...plane },
];

function table(): Dataset {
  const rows = [...ROWS].sort((a, b) => a.t - b.t);
  const words = (name: string, get: (r: Row) => string): AttributeColumn => {
    const categories = [...new Set(['', ...rows.map(get)])];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => categories.indexOf(get(r))), min: 0, max: categories.length - 1, categories };
  };
  const num = (name: string, get: (r: Row) => number | undefined): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(rows, (r) => get(r) ?? NaN), min: 0, max: 9 });
  const n = rows.length;
  return {
    id: 'battles', name: 'battles', count: n, timeSorted: true, timeRange: [0, 61],
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p), personLabels: LABELS,
    sessionId: Uint32Array.from(rows, (r) => r.m), sessionLabels: ['first', 'second'], teamLabels: [], teamId: null,
    attrs: [
      words('event', (r) => r.event ?? 'position'), words('kind', () => 'ship'), words('unitKind', (r) => r.kind ?? ''), words('unitType', (r) => r.type ?? ''),
      words('ammoType', (r) => r.ammo ?? ''), num('value', (r) => r.value), num('seconds', (r) => r.seconds),
    ],
  } as unknown as Dataset;
}

describe('a ship of two battles loaded together', () => {
  it('burns in the battle it was set afire in, as long as it did there', () => {
    const f = firesOf(table());
    expect(Array.from({ length: f.count }, (_, k) => [f.match[k], f.from[k], f.to[k]])).toEqual([[0, 10, 50], [1, 20, 60.25]]);
    const now = (t: number, m: number) => burningOn(f, 0, t, undefined, m).fires.length;
    expect([now(15, 0), now(15, 1), now(55, 0), now(55, 1)]).toEqual([1, 0, 0, 1]);
    expect([burningCount(f, 30).fires, burningCount(f, 30, 0).fires, burningCount(f, 15, 1).fires]).toEqual([2, 1, 0]);
    expect(burningAt(f, 30, 9, () => {})).toBe(2);
  });

  it('has flames only where the battle drawn burns', () => {
    const f = firesOf(table());
    const drawn = (t: number, m: number) => {
      const poseOf = (_p: number, _b: unknown, out: FirePose) => ((out.f = [1, 0, 0]), (out.u = [0, 1, 0]), true);
      return new FireLayer().build(f, { t, eye: [0, 50, 50], pixelSize: () => 0.1, units: 1, poseOf, matchOf: () => m }, new VertexBuffer());
    };
    expect([drawn(15, 0), drawn(15, 1), drawn(55, 0), drawn(55, 1)]).toEqual([1, 0, 0, 1]);
  });

  it('has the planes of that battle, and counts what is out in it', () => {
    const d = table();
    expect([planesAt(d, 1, 35, 0), planesAt(d, 1, 35, 1), planesAt(d, 1, 41, 1), planesAt(d, 0, 35, 1)]).toEqual([7, 4, 3, null]);
    expect(planeEnds(d, 1, 1)).toEqual(Float64Array.of(Infinity, Infinity, Infinity, 40));
    // No battle said: the first it flies in, never the losses of both.
    expect(planesAt(d, 1, 50)).toBe(7);
    expect([unitsOutAt(d, 40, 0), unitsOutAt(d, 40, 1), unitsOutAt(d, 20)]).toEqual([{}, { fighter: 1 }, { fighter: 2 }]);
    expect([dropsFalling(dropsOf(d), 42, 0), dropsFalling(dropsOf(d), 42, 1)]).toEqual([{ bomb: 1 }, {}]);
  });
});

describe('a player with two bodies at once in one round', () => {
  it('keeps the body of another round that has the same number', () => {
    const persons = new Dictionary();
    const p = persons.intern('Pell');
    // Round 0: bodies 11 and 12 at once. Round 1: one body, numbered 12.
    const rows = [[11, 0, 0], [12, 1, 0], [11, 2, 0], [12, 3, 0], [11, 4, 0], [12, 0, 1], [12, 4, 1]];
    const ids = new Uint32Array(rows.length).fill(p);
    expect(splitSecondBodies(ids, persons, new Uint32Array(rows.length), ['operator'], Float64Array.from(rows, (r) => r[0]), Float64Array.from(rows, (r) => r[1]), Uint32Array.from(rows, (r) => r[2]))).toBe(1);
    expect(Array.from(ids, (i) => persons.labels[i])).toEqual(['Pell', 'Pell · body 2', 'Pell', 'Pell · body 2', 'Pell', 'Pell', 'Pell']);
  });
});
