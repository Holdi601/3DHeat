import { describe, expect, it } from 'vitest';
import cases from './pass.fixture.json';
import { boxGap, covered, frameOf, inFrame, landed, nearest, passed, type Body, type Frame, type Vec } from './pass';

interface Case { body: Body; pose: [Vec, Vec]; frame: Frame; near: number[]; passed: (number | string | null)[]; e: Vec; v: Vec; landed: (number | string | null)[]; covered: (number | string | null)[] | null }

// A tank: 7 m long, 3 m wide, 2 m high, its point on the ground.
const TANK: Body = { hl: 3.5, hw: 1.5, bottom: 0, top: 2 };

describe('how a shot passed a target', () => {
  it('knows the target’s own frame', () => {
    // Heading east: forward is +x, right is south.
    const f = frameOf(90);
    expect(inFrame(f, 5, 0, 0)[0]).toBeCloseTo(5);
    expect(inFrame(f, 0, -2, 0)[2]).toBeCloseTo(2);
    // Banked 90 degrees to the right, its right wing points down and its top to the right.
    const r = frameOf(0, 0, 90);
    expect(inFrame(r, 0, 0, -3)[2]).toBeCloseTo(3);
    expect(inFrame(r, 4, 0, 0)[1]).toBeCloseTo(4);
    // Nose up 30 degrees.
    expect(inFrame(frameOf(0, 30), 0, 0, 1)[0]).toBeCloseTo(0.5);
  });

  it('measures the gap to a box, not to its middle', () => {
    expect(boxGap(TANK, 0, 1, 0)).toBe(0);
    expect(boxGap(TANK, 6.5, 1, 5.5)).toBeCloseTo(5);
    const n = nearest(TANK, [-100, 5, 0], [100, 5, 0]);
    expect(n.gap).toBeCloseTo(3);
    // A piece that only comes closer is nearest at its end.
    expect(nearest(TANK, [100, 1, 0], [10, 1, 0])).toMatchObject({ s: 1, gap: 6.5 });
  });

  it('names over, under and beside by the face passed', () => {
    const over = passed(TANK, nearest(TANK, [-50, 3, 2], [50, 3, 2]));
    expect(over).toMatchObject({ kind: 'over' });
    expect(over.up).toBeCloseTo(2);
    expect(passed(TANK, nearest(TANK, [0, 1, -20], [30, 1, 10])).kind).toBe('beside');
    const plane: Body = { hl: 8, hw: 6, bottom: -1.5, top: 2.5 };
    expect(passed(plane, nearest(plane, [-200, -9, 0], [200, -9, 0]))).toMatchObject({ kind: 'under', distance: 7.5, up: -9.5 });
  });

  it('tells short, over and beside of an impact along the line of fire', () => {
    const north = frameOf(0);
    // Fired from the south, flat; 12 m before the middle: 8.5 m from the bow line's end.
    const s = landed(TANK, north, [1, -12, 0], [0, 500, -10], [0, 1]);
    expect(s.kind).toBe('short');
    expect(s.distance).toBeCloseTo(8.5);
    expect(s.fwd).toBeCloseTo(-12);
    // Carried on 12 m it would have been 0.24 m under the ground there: 1.24 m under the middle.
    expect(s.passUp).toBeCloseTo(-1.24);
    expect(landed(TANK, north, [0, 20, 0], [0, 500, -100], [0, 1]).kind).toBe('over');
    expect(landed(TANK, north, [9, -5, 0], [0, 500, -10], [0, 1]).kind).toBe('beside');
    // A bomb straight down has no way in on the ground: the line from who dropped it.
    expect(landed(TANK, north, [0, -30, 0], [0, 0, -200], [0, 1]).kind).toBe('short');
    expect(landed(TANK, north, [0, -30, 0], [0, 0, -200], [0, -1]).kind).toBe('over');
  });

  it('carries a stopped shot on to what it would have passed by', () => {
    const c = covered(TANK, frameOf(0), [4, -10, 1], [0, 300, 0], 60)!;
    expect(c.kind).toBe('cover');
    expect(c.distance).toBeCloseTo(2.5);
    // Leading away: no cover.
    expect(covered(TANK, frameOf(0), [4, 10, 1], [0, 300, 0], 60)).toBeNull();
  });
});

describe('the converters’ own reckoning (tools/extractor-kit/check/heat3d_pass.py)', () => {
  it('gives the same numbers', () => {
    const num = (v: number | string | null) => (v === null ? NaN : v);
    const flat = (m: ReturnType<typeof passed>) => [m.kind, m.distance, m.right, m.up, m.fwd, m.passUp];
    const same = (got: (number | string)[], want: (number | string | null)[]) =>
      want.forEach((w, i) => (typeof w === 'string' ? expect(got[i]).toBe(w) : w === null ? expect(got[i]).toBeNaN() : expect(got[i]).toBeCloseTo(num(w) as number, 4)));
    expect(cases.length).toBe(80);
    for (const c of cases as unknown as Case[]) {
      const n = nearest(c.body, inFrame(c.frame, ...c.pose[0]), inFrame(c.frame, ...c.pose[1]));
      same([n.s, n.gap, ...n.at], c.near);
      same(flat(passed(c.body, n)), c.passed);
      same(flat(landed(c.body, c.frame, c.e, c.v, [0, 1])), c.landed);
      const w = covered(c.body, c.frame, c.e, c.v, 40);
      if (c.covered) same(flat(w!), c.covered);
      else expect(w).toBeNull();
    }
  });
});
