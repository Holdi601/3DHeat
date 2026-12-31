import { describe, expect, it } from 'vitest';
import { circle } from '../../match/abilityArea';
import { strongColour } from '../../figures/iconColour';
import { shownAt, type AbilityFacts } from '../../match/abilityShown';
import type { Use } from '../../match/abilityUses';
import { fillsPicture, groundOf, objectPath, rangeOf, type Where } from './abilityLook';

const use = (more: Partial<Use> = {}): Use => ({ person: 0, row: 0, time: 10, start: 9, ability: 'ember_ring', kind: 'ability', level: 1, target: '', placeRow: -1, at: [5, 0, 0], ...more });
const facts: AbilityFacts = { name: 'Ember Ring', castRange: 8, duration: 4, area: { shape: 'circle', at: 'point', radius: 2 } };
const now = (t: number, f: AbilityFacts = facts, u = use()) => shownAt([u], t, () => f)[0];
const where: Where = { then: [0, 0, 0], now: [1, 0, 0], to: [5, 0, 0], dir: null };
const radius = (o: readonly (readonly [number, number, number])[], x: number) => Math.hypot(o[0][0] - x, o[0][2]);

describe('what the ability layer draws', () => {
  it('the area and the range are two things: one where it lands, one round the hero', () => {
    expect(radius(groundOf(now(10.2), where, 1, 48)!, 5)).toBeCloseTo(2);
    expect(radius(rangeOf(now(10.2), where, 1, 1, 48)!, 0)).toBeCloseTo(8);
  });

  it('the area is drawn round as the cast goes on, and is there until it ends', () => {
    expect(groundOf(now(9.5), where, 1, 48)!.length).toBeLessThan(30);
    expect(groundOf(now(13.9), where, 1, 48)!.length).toBe(49);
    expect(now(14.1)).toBeUndefined();
  });

  it('the range goes a moment after the cast, and one over the whole map is no ring', () => {
    expect(rangeOf(now(11.5), where, 1, 1, 48)).toBeNull();
    expect(rangeOf(now(10.2, { ...facts, castRange: 90000 }), where, 1, 1, 48)).toBeNull();
  });

  it('what lasts round a hero goes with them, what is over at once stays', () => {
    const self = (duration?: number): AbilityFacts => ({ area: { shape: 'circle', at: 'self', radius: 3 }, duration });
    expect(radius(groundOf(now(10.2, self(5)), where, 1, 48)!, 1)).toBeCloseTo(3);
    expect(radius(groundOf(now(10.2, self()), where, 1, 48)!, 0)).toBeCloseTo(3);
  });

  it('a flying thing trails back the way it came', () => {
    const o = { person: 0, row: 0, ability: 'gust', effect: false, from: 0, to: 2, path: [0, 0, 0, 0, 2, 20, 0, 0] };
    const p = objectPath(o, 1, 1, 'red');
    expect(p.points[1][0]).toBeCloseTo(10);
    expect(p.points[0][0]).toBeCloseTo(8.8);
  });

  it("an icon's colour is its strongest one, grey none", () => {
    const px = [...Array(40).fill([90, 90, 90, 255]).flat(), ...Array(10).fill([20, 60, 180, 255]).flat()];
    expect(strongColour(px)).toMatch(/^rgb\(26 78 235\)$/);
    expect(strongColour(Array(40).fill([90, 90, 90, 255]).flat())).toBeNull();
  });

  it('hardly fills an area the camera stands in, so it does not colour everybody', () => {
    const ring = circle([0, 0, 0], 10, 24);
    expect(fillsPicture(ring, [0, 5, 5])).toBe(true);
    expect(fillsPicture(ring, [0, 20, 20])).toBe(false);
  });
});
