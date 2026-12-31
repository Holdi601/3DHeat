import { describe, expect, it } from 'vitest';
import { catalogIndexItem } from './packIndexFiles';

describe('ability numbers in the catalogue index', () => {
  const ring = { id: 'ember_ring', name: 'Ember Ring', kind: 'ability' };
  it('carries what the ability layer draws from, and no more', () => {
    expect(catalogIndexItem({ ...ring, numbers: { radius: [200, 300], duration: 4, manaCost: 50, id: 71 } })?.numbers).toEqual({ radius: [200, 300], duration: 4 });
  });
  it('carries the ground it covers, its shape only where we know how to draw it', () => {
    const grows = { shape: 'circle', at: 'self', radius: [2, 3], grows: { to: 30, seconds: 0.6 } };
    expect(catalogIndexItem({ ...ring, area: grows, behaviour: ['no_target'] })).toMatchObject({ area: grows, noTarget: true });
    expect(catalogIndexItem({ ...ring, area: { shape: 'line', at: 'self', width: 2, length: 20, keys: { width: 'w' } } })?.area).toEqual({ shape: 'line', at: 'self', width: 2, length: 20 });
    expect(catalogIndexItem({ ...ring, area: { shape: 'blob', at: 'self', radius: 2 } })).not.toHaveProperty('area');
  });
  it('carries none that are no numbers, and none of a unit', () => {
    expect(catalogIndexItem({ ...ring, numbers: { radius: 'wide', duration: [] } })).not.toHaveProperty('numbers');
    expect(catalogIndexItem({ ...ring, kind: 'hero', numbers: { radius: 200 } })).not.toHaveProperty('numbers');
  });
});
