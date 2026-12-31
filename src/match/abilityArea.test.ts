import { describe, expect, it } from 'vitest';
import { radiusAt, shapeOf, type AbilityArea, type GroundShape, type Placed } from './abilityArea';

const at = (more: Partial<Placed> = {}): Placed => ({ hero: [0, 2, 0], to: [10, 2, 0], dir: null, level: 1, since: 0, scale: 1, ...more });
const of = (a: AbilityArea, p: Placed) => {
  const s = shapeOf(a, p, {} as GroundShape);
  return s && { ...s };
};

describe('the ground an ability covers', () => {
  it('a circle at its true size, round the point, the hero or the one hit', () => {
    const a: AbilityArea = { shape: 'circle', at: 'point', radius: [3, 5] };
    expect(of(a, at({ level: 2 }))).toMatchObject({ shape: 'circle', x: 10, y: 2, z: 0, a: 5 });
    expect(of({ ...a, at: 'self' }, at({ scale: 2 }))).toMatchObject({ x: 0, y: 2, z: 0, a: 6 });
    expect(of(a, at({ to: null }))).toBeNull();
  });

  it('a ring keeps its hole', () => {
    expect(of({ shape: 'ring', at: 'point', radius: 6, inner: 4 }, at({ scale: 2 }))).toMatchObject({ shape: 'ring', a: 12, b: 8 });
    expect(of({ shape: 'ring', at: 'point', radius: 6 }, at())).toMatchObject({ shape: 'circle', a: 6 });
  });

  it('grows to its size, or by steps', () => {
    expect(radiusAt({ shape: 'circle', at: 'self', radius: 1, grows: { to: 30, seconds: 0.6 } }, 1, 0.3)).toBeCloseTo(15.5);
    expect(radiusAt({ shape: 'circle', at: 'self', radius: 1, grows: { to: 30, seconds: 0.6 } }, 1, 9)).toBe(30);
    expect(radiusAt({ shape: 'circle', at: 'point', radius: 5, grows: { by: 1, every: 0.8 } }, 1, 1.7)).toBe(7);
  });

  it('a line from the hero the way it was aimed, opening to its far end', () => {
    expect(of({ shape: 'line', at: 'self', width: 2, widthEnd: 6, length: 20 }, at())).toMatchObject({ shape: 'line', x: 0, z: 0, dx: 1, dz: 0, a: 20, b: 1, c: 3 });
  });

  it('a cone as wide as its angle', () => {
    const s = of({ shape: 'cone', at: 'self', length: 10, angle: 90 }, at())!;
    expect(s).toMatchObject({ shape: 'cone', x: 0, z: 0, dx: 1, a: 10 });
    expect(s.b).toBeCloseTo(Math.PI / 4);
  });

  it('a wall across the way it was thrown, where it was aimed at', () => {
    const s = of({ shape: 'wall', at: 'point', width: 8 }, at())!;
    // From one end to the other, eight long, its middle at the point.
    expect([s.x + (s.dx * s.a) / 2, s.z + (s.dz * s.a) / 2]).toEqual([10, 0]);
    expect(s.a).toBe(8);
    expect(Math.abs(s.dx)).toBeCloseTo(0);
    expect(s.b).toBeLessThan(0.5);
  });

  it('nothing where no direction is recorded; the way the hero looked where that is', () => {
    const a: AbilityArea = { shape: 'line', at: 'self', width: 2, length: 20 };
    expect(of(a, at({ to: null }))).toBeNull();
    expect(of(a, at({ to: null, dir: [0, 0, 1] }))).toMatchObject({ dx: 0, dz: 1 });
  });
});
