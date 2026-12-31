import { describe, expect, it } from 'vitest';
import { Glides, GLIDE_MS } from './glide';

describe('what someone else moves glides', () => {
  it('from where it is drawn, the short way round, and stops at the place', () => {
    let now = 0;
    const g = new Glides<{ x: number; yaw: number; at?: number[] }>(() => now);
    const a = { x: 0, yaw: 3 };
    const b = { x: 10, yaw: -3 };
    g.note('s', a, b);
    expect(g.shown('s', b).x).toBe(0);
    now = GLIDE_MS / 2;
    expect(g.shown('s', b).x).toBeCloseTo(5);
    expect(Math.cos(g.shown('s', b).yaw)).toBeCloseTo(-1);
    // Moved on meanwhile: on from here, not back to the start.
    const c = { x: 20, yaw: -3 };
    g.note('s', b, c);
    expect(g.shown('s', c).x).toBeCloseTo(5);
    now += GLIDE_MS;
    expect(g.shown('s', c)).toBe(c);
    expect(g.moving()).toBe(false);
  });

  it('is drawn once more when it is there: the last picture on the way is a little short of the place', () => {
    let now = 0;
    const g = new Glides<{ x: number }>(() => now);
    expect(g.step()).toBe(false);
    g.note('s', { x: 0 }, { x: 10 });
    expect(g.step()).toBe(true);
    now = GLIDE_MS - 10;
    expect(g.step()).toBe(true);
    now = GLIDE_MS + 6;
    expect(g.moving()).toBe(false);
    expect(g.step()).toBe(true);
    expect(g.step()).toBe(false);
  });

  it('nothing to do where nothing moved, forms differ, or a hand here took it', () => {
    const g = new Glides<{ p: number[]; kind: string }>(() => 0);
    const a = { p: [1, 2], kind: 'a' };
    g.note('s', a, { ...a });
    expect(g.moving()).toBe(false);
    const b = { p: [1, 2, 3], kind: 'b' };
    g.note('s', a, b);
    expect(g.shown('s', b)).toEqual(b);
    g.stop('s');
    expect(g.moving('s')).toBe(false);
  });
});
