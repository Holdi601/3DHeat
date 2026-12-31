import { describe, expect, it } from 'vitest';
import { areaOutline, radiusAt, type AbilityArea, type Placed, type Vec3 } from './abilityArea';

const at = (more: Partial<Placed> = {}): Placed => ({ hero: [0, 2, 0], to: [10, 2, 0], dir: null, level: 1, since: 0, scale: 1, corners: 48, ...more });
const far = (o: Vec3[], from: Vec3) => o.map((p) => Math.hypot(p[0] - from[0], p[2] - from[2]));

describe('the ground an ability covers', () => {
  it('a circle at its true size, round the point, the hero or the one hit', () => {
    const a: AbilityArea = { shape: 'circle', at: 'point', radius: [3, 5] };
    for (const d of far(areaOutline(a, at({ level: 2 }))!, [10, 2, 0])) expect(d).toBeCloseTo(5);
    for (const d of far(areaOutline({ ...a, at: 'self' }, at({ scale: 2 }))!, [0, 2, 0])) expect(d).toBeCloseTo(6);
    expect(areaOutline(a, at({ to: null }))).toBeNull();
  });

  it('grows to its size, or by steps', () => {
    expect(radiusAt({ shape: 'circle', at: 'self', radius: 1, grows: { to: 30, seconds: 0.6 } }, 1, 0.3)).toBeCloseTo(15.5);
    expect(radiusAt({ shape: 'circle', at: 'self', radius: 1, grows: { to: 30, seconds: 0.6 } }, 1, 9)).toBe(30);
    expect(radiusAt({ shape: 'circle', at: 'point', radius: 5, grows: { by: 1, every: 0.8 } }, 1, 1.7)).toBe(7);
  });

  it('a line from the hero the way it was aimed, opening to its far end', () => {
    const o = areaOutline({ shape: 'line', at: 'self', width: 2, widthEnd: 6, length: 20 }, at())!;
    expect(o.map((p) => [Math.round(p[0]), Math.round(p[2])])).toEqual([[0, -1], [20, -3], [20, 3], [0, 1], [0, -1]]);
  });

  it('a cone as wide as its angle', () => {
    const o = areaOutline({ shape: 'cone', at: 'self', length: 10, angle: 90 }, at())!;
    expect(o[1][0]).toBeCloseTo(Math.SQRT1_2 * 10);
    expect(o[1][2]).toBeCloseTo(-Math.SQRT1_2 * 10);
    expect(o[0]).toEqual(o[o.length - 1]);
  });

  it('a wall across the way it was thrown, where it was aimed at', () => {
    const o = areaOutline({ shape: 'wall', at: 'point', width: 8 }, at())!;
    expect(Math.min(...o.map((p) => p[2]))).toBeCloseTo(-4);
    expect(Math.max(...o.map((p) => p[2]))).toBeCloseTo(4);
    expect(o.every((p) => Math.abs(p[0] - 10) < 0.5)).toBe(true);
  });

  it('nothing where no direction is recorded; the way the hero looked where that is', () => {
    const a: AbilityArea = { shape: 'line', at: 'self', width: 2, length: 20 };
    expect(areaOutline(a, at({ to: null }))).toBeNull();
    expect(areaOutline(a, at({ to: null, dir: [0, 0, 1] }))![1][2]).toBeCloseTo(20);
  });
});
