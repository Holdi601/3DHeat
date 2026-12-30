import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { partHitFilters, partHitKept, vehiclePartOf, withPartHit } from './partHitFilter';

const set = (cats: string[]): Dataset =>
  ({ attrs: [{ name: 'hitgroup', kind: 'category', categories: cats, data: new Uint32Array(1), min: 0, max: cats.length - 1 } as AttributeColumn] }) as unknown as Dataset;

describe('Filter › Part hit', () => {
  it('the four parts from the hit groups the recording names', () => {
    const d = set(['generic', 'head', 'chest', 'stomach', 'left_arm', 'right_leg', 'neck']);
    const f = partHitFilters(d);
    expect(f.map((x) => x.part)).toEqual(['head', 'chest', 'arms', 'legs']);
    expect(f[0].filter).toEqual({ kind: 'categories', column: 'hitgroup', allowed: [1, 6] });
  });

  it('only what is there; nothing without the column', () => {
    expect(partHitFilters(set(['head', 'generic'])).map((x) => x.part)).toEqual(['head']);
    expect(partHitFilters({ attrs: [] } as unknown as Dataset)).toEqual([]);
  });

  it('one at a time; the same again takes it off', () => {
    const d = set(['head', 'chest', 'left_leg']);
    const a = withPartHit([], d, 'head');
    expect(a.map((f) => partHitKept(f, d))).toEqual(['head']);
    const b = withPartHit(a, d, 'legs');
    expect(b.map((f) => partHitKept(f, d))).toEqual(['legs']);
    expect(withPartHit(b, d, 'legs')).toEqual([]);
  });

  it('vehicles: turret, hull, tracks or engine from the part struck', () => {
    const d = { attrs: [{ name: 'hitPartName', kind: 'category', categories: ['turret_front_dm', 'body_side', 'track_l_dm', 'engine_dm', 'gun_barrel_dm', 'transmission_dm', 'hull_front'], data: new Uint32Array(1), min: 0, max: 6 } as AttributeColumn] } as unknown as Dataset;
    const f = partHitFilters(d);
    expect(f.map((x) => x.part)).toEqual(['turret', 'hull', 'tracks', 'engine']);
    expect(f[1].filter).toEqual({ kind: 'categories', column: 'hitPartName', allowed: [1, 6] });
    expect(f[3].filter).toEqual({ kind: 'categories', column: 'hitPartName', allowed: [3, 5] });
    // The gun is none of the four: it stays out of all of them.
    expect(vehiclePartOf('gun_barrel_dm')).toBeNull();
    const a = withPartHit([], d, 'tracks');
    expect(a.map((x) => partHitKept(x, d))).toEqual(['tracks']);
    expect(withPartHit(a, d, 'tracks')).toEqual([]);
  });
});
