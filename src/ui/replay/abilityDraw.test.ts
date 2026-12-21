import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { factsOf, groundCircle, targetPerson } from './abilityDraw';

const top = (x: number, _y: number, z: number) => ({ x, y: z });

describe('ability layer', () => {
  it("draws the circle at the game's radius", () => {
    const pts = groundCircle(top, [10, 0, 20], 5).replace('Z', '').split(/[ML]/).slice(1).map((s) => s.split(' ').map(Number));
    for (const [x, y] of pts) expect(Math.hypot(x - 10, y - 20)).toBeCloseTo(5, 0);
    expect(groundCircle(top, [0, 0, 0], 5, 0.5)).not.toContain('Z');
  });
  it('draws none that reaches behind the camera', () => {
    expect(groundCircle((x, y, z) => (z > 0 ? null : { x, y }), [0, 0, 0], 5)).toBe('');
  });
  it('takes only numbers the catalogue has', () => {
    expect(factsOf({ name: 'Ember Ring', numbers: { radius: [200, 300] } })).toEqual({ name: 'Ember Ring', radius: [200, 300], duration: undefined, channelTime: undefined });
    expect(factsOf(undefined)).toBeNull();
  });
  it('finds a target by hero, by its display name too, and none when two play it', () => {
    const d = (ids: number[]) => ({ count: 3, personId: Uint32Array.from([0, 1, 2]), attrs: [{ name: 'hero', kind: 'category', categories: ['Bramblewick', 'Clockwork Heron'], data: Uint32Array.from(ids) }] }) as unknown as Dataset;
    const nameOf = (id: string) => (id === 'npc_dota_hero_oskarine' ? 'Clockwork Heron' : '');
    expect(targetPerson(d([0, 1, 0]), 'hero_oskarine', nameOf)).toBe(1);
    expect(targetPerson(d([0, 1, 1]), 'hero_oskarine', nameOf)).toBe(-1);
    expect(targetPerson(d([0, 1, 0]), 'lantern', nameOf)).toBe(-1);
  });
});
