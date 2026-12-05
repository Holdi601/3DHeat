import { describe, expect, it } from 'vitest';
import { drape, findLeg, legFits, moverOf, poseAlong, routeLegs, simplify, type GroundProbe, type Mover } from './groundPath';
import { assign, formationPoints, slots } from './formation';
import { readPlan, type Vec3 } from './plan';
import { CATALOG } from '../figures/catalog';

/**
 * A made-up level: flat ground at 0 with a steep hill (a cone 60 m high, 80 m
 * round) at (100, 0), a building (a 20 m box, 10 m tall) at (100, 60), a
 * lake (water at 0, the bottom at -3) at x 40..60, z 100..200, and a tunnel
 * through a ridge: the ridge 30 m high along z = -100 (x from -500 to 500,
 * 20 m deep), a 6 m high bore through it at x 0..8.
 */
function level(): GroundProbe {
  const hill = (x: number, z: number) => Math.max(0, 60 - Math.hypot(x - 100, z) * 1.5);
  const inBuilding = (x: number, z: number) => Math.abs(x - 100) < 10 && Math.abs(z - 60) < 10;
  const inLake = (x: number, z: number) => x > 40 && x < 60 && z > 100 && z < 200;
  const inRidge = (x: number, z: number) => Math.abs(z + 100) < 10 && Math.abs(x) < 500;
  const inBore = (x: number) => x > 0 && x < 8;
  /** The surfaces at (x, z), top first: height and whether water. */
  const column = (x: number, z: number): { y: number; water: boolean }[] => {
    const out: { y: number; water: boolean }[] = [];
    if (inRidge(x, z)) {
      out.push({ y: 30, water: false });
      if (inBore(x)) out.push({ y: 6, water: false }, { y: 0, water: false });
      return out;
    }
    if (inBuilding(x, z)) return [{ y: 10, water: false }, { y: 0, water: false }];
    if (inLake(x, z)) return [{ y: 0, water: true }, { y: -3, water: false }];
    return [{ y: hill(x, z), water: false }];
  };
  /** Whether a point is inside something solid. */
  const solid = (x: number, y: number, z: number): boolean => {
    if (inRidge(x, z)) return !(inBore(x) && y > 0 && y < 6) && y < 30;
    if (inBuilding(x, z)) return y < 10;
    if (inLake(x, z)) return y < -3;
    return y < hill(x, z);
  };
  return {
    ready: () => true,
    down: (x, y, z, reach) => {
      for (const s of column(x, z)) if (s.y <= y + 1e-9 && y - s.y <= reach) return s;
      return null;
    },
    hits: (ax, ay, az, bx, by, bz) => {
      const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay, bz - az) / 0.5));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        if (solid(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)) return true;
      }
      return false;
    },
    hasWater: () => true,
    hasNav: () => false,
  };
}

const tank = moverOf('m1a2-abrams')!;
const p = (x: number, z: number, y = 0): Vec3 => ({ x, y, z });

function run<T>(gen: Generator<unknown, T, void>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/** Highest the line ever gets, and whether it passes through the inside of something. */
function check(line: Vec3[], probe: GroundProbe, m: Mover): { top: number; through: boolean } {
  let top = -Infinity;
  let through = false;
  for (let i = 0; i + 1 < line.length; i++) {
    top = Math.max(top, line[i].y);
    if (probe.hits(line[i].x, line[i].y + m.step + 0.3, line[i].z, line[i + 1].x, line[i + 1].y + m.step + 0.3, line[i + 1].z)) through = true;
  }
  return { top, through };
}

describe('ground routes', () => {
  it('know who drives: a tank on tracks, a soldier on foot, a ship on water, an aircraft not at all', () => {
    expect(tank.kind).toBe('tracks');
    expect(moverOf('soldier')?.kind).toBe('foot');
    const ship = Object.keys(CATALOG).find((k) => CATALOG[k].domain === 'sea')!;
    expect(moverOf(ship)?.water).toBe('only');
    expect(moverOf('f-16c')).toBeNull();
  });

  it('go straight on open ground, laid on it', () => {
    const leg = run(findLeg(level(), tank, 1, p(-100, 30), p(-20, 30)));
    expect(leg.reached).toBe(true);
    // Flat: the straight line, thinned to its two ends.
    expect(leg.points).toHaveLength(2);
  });

  it('go round a hill too steep to climb, never over or through it', () => {
    const lv = level();
    const leg = run(findLeg(lv, tank, 1, p(20, 0), p(180, 0)));
    expect(leg.reached).toBe(true);
    const c = check(leg.points, lv, tank);
    expect(c.through).toBe(false);
    // The hill's top is 60 m; going round it, the tank stays low (its flank is far too steep for tracks).
    expect(c.top).toBeLessThan(25);
    // And it ends where it was sent.
    expect(leg.points[leg.points.length - 1]).toMatchObject({ x: 180, z: 0 });
  });

  it('go round a building and a lake, not through them', () => {
    const lv = level();
    const a = run(findLeg(lv, tank, 1, p(100, 40), p(100, 80)));
    expect(a.reached).toBe(true);
    expect(check(a.points, lv, tank).through).toBe(false);
    expect(a.points.length).toBeGreaterThan(2);
    const b = run(findLeg(lv, tank, 1, p(30, 150), p(70, 150)));
    expect(b.reached).toBe(true);
    // No point of the way on the water.
    for (let i = 0; i + 1 < b.points.length; i++) {
      for (let k = 0; k <= 10; k++) {
        const x = b.points[i].x + ((b.points[i + 1].x - b.points[i].x) * k) / 10;
        const z = b.points[i].z + ((b.points[i + 1].z - b.points[i].z) * k) / 10;
        expect(x > 41 && x < 59 && z > 101 && z < 199).toBe(false);
      }
    }
  });

  it('take the tunnel through a ridge', () => {
    const lv = level();
    const leg = run(findLeg(lv, tank, 1, p(4, -60), p(4, -140)));
    expect(leg.reached).toBe(true);
    // Through the bore: never up on the ridge.
    expect(Math.max(...leg.points.map((q) => q.y))).toBeLessThan(5);
  });

  it('stop at the nearest place it can reach when the end is in something', () => {
    const lv = level();
    const r = run(routeLegs(lv, tank, 1, [p(60, 60), p(100, 60, 10)]));
    expect(r.short).toBe(true);
    const end = r.points[1];
    // Not inside the building.
    expect(Math.abs(end.x - 100) >= 10 || Math.abs(end.z - 60) >= 10).toBe(true);
    expect(legFits(r.legs[0], r.points[0], r.points[1])).toBe(true);
  });

  it('lay a straight line on the surface', () => {
    const line = drape([p(40, 0), p(160, 0)], 2, 1, level());
    expect(Math.max(...line.map((q) => q.y))).toBeGreaterThan(55);
  });

  it('thin a line to what changes it, and pose a vehicle on it', () => {
    const pts = [p(0, 0), p(1, 0), p(2, 0), p(3, 0, 0), p(4, 0, 1), p(5, 0, 2)];
    expect(simplify(pts, 0.05)).toHaveLength(3);
    const r = poseAlong([p(0, 0), p(0, -10, 0), p(0, -20, 5)], 0.75, 2);
    expect(r.yaw).toBeCloseTo(0, 3);
    expect(r.pitch).toBeGreaterThan(0.3);
  });
});

describe('formations', () => {
  it('put units in their shape facing the way they go', () => {
    expect(slots('column', 3, 10)).toEqual([
      { r: 0, f: -0 },
      { r: 0, f: -10 },
      { r: 0, f: -20 },
    ]);
    const w = slots('wedge', 4, 10);
    expect(w[0]).toEqual({ r: 0, f: -0 });
    expect(w.slice(1).every((q) => q.f < 0)).toBe(true);
    // A line, sent north (-z): across it, along x, 10 apart round the point.
    const each = formationPoints('line', [p(-5, 50), p(5, 50)], [p(0, 50), p(0, 0)], 10);
    const xs = each.map((r) => r[1].x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(-5);
    expect(xs[1]).toBeCloseTo(5);
    for (const r of each) expect(r[1].z).toBeCloseTo(0);
  });

  it('let nobody cross the group to get to their place', () => {
    expect(assign([
      [1, 10, 10],
      [10, 10, 1],
      [10, 1, 10],
    ])).toEqual([0, 2, 1]);
    // The left unit takes the left place.
    const each = formationPoints('line', [p(-50, 50), p(50, 50)], [p(0, 50), p(0, 0)], 10);
    expect(each[0][1].x).toBeLessThan(each[1][1].x);
  });
});

describe('plans', () => {
  it('keep legs, looks and group moves through a file', () => {
    const text = JSON.stringify({
      version: 3,
      teams: [{ id: 'a', name: 'A', color: [1, 0, 0] }],
      arrowLook: { width: 0.5, dash: true, junk: 3 },
      arrows: [{ id: 'r1', step: 0, team: 'a', style: 'move', points: [p(0, 0), p(10, 0)], legs: [[p(0, 0), p(5, 3), p(10, 0)]], look: { opacity: 0.4, head: 2 }, group: 'g1', formation: 'wedge', straight: false }],
    });
    const plan = readPlan(text);
    expect(plan.arrowLook).toEqual({ width: 0.5, dash: true });
    const a = plan.arrows[0];
    expect(a.legs?.[0]).toHaveLength(3);
    expect(a.look).toEqual({ opacity: 0.4, head: 2 });
    expect(a.group).toBe('g1');
    expect(a.formation).toBe('wedge');
    expect(a.straight).toBeUndefined();
  });
});
