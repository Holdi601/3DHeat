import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_LAYER, emptyPlan, posesAt, readPlan, type Plan } from './plan';
import { usePlanStore } from '../state/planStore';
import { wrapAngle } from './keyframes';
import { applyOps, diffPlans } from './ops';
import { fireEffects, shotTime, SMALL_ARMS, throwEffects } from './fire';
import { BoardScene } from './scene';
import { setTerrain } from './timing';
import { gamePreset } from './games';

/**
 * Regression tests for the tactics board's playback (user test 2026-12-12):
 * units turn round corners instead of snapping (T1), turrets keep a point or
 * their angle to the hull and turn there at their speed (T2), shots, impacts
 * and throws play out (T3), aircraft fly at a height and climb, dive and
 * bank (T9) - and all of it is the same on every member of a shared board.
 */

const at = (x: number, z: number, y = 0) => ({ x, y, z });
const st = () => usePlanStore.getState();

function place(kind: string, x: number, z: number): string {
  st().setKind(kind);
  st().click(at(x, z), null);
  return st().selected!;
}
function route(figure: string, ...pts: [number, number][]) {
  st().setTool('waypoints');
  st().click(at(0, 0), figure);
  for (const [x, z] of pts) st().click(at(x, z), null);
  st().finish();
  st().setTool('select');
}
/** The plan with set step seconds (not real time), so a share of a step is a share of its route. */
const timed = (seconds = 10): Plan => ({ ...st().plan, realTime: false, steps: st().plan.steps.map((s) => ({ ...s, seconds })) });

/** The largest jump of a figure's heading between samples `n` apart over a step. */
function biggestTurn(plan: Plan, id: string, n = 400, step = 0): number {
  let prev = posesAt(plan, step, 0).get(id)!.yaw;
  let most = 0;
  for (let i = 1; i <= n; i++) {
    const y = posesAt(plan, step, i / n).get(id)!.yaw;
    most = Math.max(most, Math.abs(wrapAngle(y - prev)));
    prev = y;
  }
  return most;
}

beforeEach(() => {
  st().clear();
  usePlanStore.setState({ past: [], future: [], step: 0, tool: 'select', selected: null, selection: [], draft: null, activeLayer: BASE_LAYER, scrub: null, yaw: 0, aimHold: true, airHeight: null, aiming: null });
  st().setGame('battlefield');
});
afterEach(() => setTerrain(null, 0));

describe('turning along a route (T1)', () => {
  it('turns a soldier round a corner and from where it faced, never in one jump', () => {
    const a = place('soldier', 0, 0);
    route(a, [10, 0], [10, 10]);
    const plan = timed();
    // Before: a quarter turn in one frame at the start and at the corner.
    expect(biggestTurn(plan, a)).toBeLessThan(0.15);
    // It still ends heading along the last leg (+z, box yaw pi), and starts facing where it was set (yaw 0).
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 1).get(a)!.yaw - Math.PI))).toBeLessThan(0.05);
    expect(Math.abs(posesAt(plan, 0, 0.001).get(a)!.yaw)).toBeLessThan(0.1);
    // Halfway along each leg it heads along it.
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 0.25).get(a)!.yaw - Math.PI / 2))).toBeLessThan(0.02);
  });

  it('turns a tank wider than a soldier, and turns smoothly when it doubles back', () => {
    const t = place('mbt', 0, 0);
    route(t, [40, 0], [40, 40], [0, 40]);
    const plan = timed(20);
    expect(biggestTurn(plan, t, 800)).toBeLessThan(0.1);
    // Round the corner at (40, 0) it is part way through the turn 2 m before it.
    const near = posesAt(plan, 0, (40 - 2) / 120).get(t)!;
    expect(near.yaw).toBeGreaterThan(Math.PI / 2 + 0.1);
    expect(near.yaw).toBeLessThan(Math.PI - 0.1);
  });

  it('turns to go, slides and turns to how it is set, when moved in the next step without a route', () => {
    const a = place('soldier', 0, 0);
    st().addStep();
    const plan = timed();
    plan.figures = plan.figures.map((f) => (f.id === a ? { ...f, keys: { ...f.keys, 1: { x: 10, y: 0, z: 0, yaw: Math.PI } } } : f));
    expect(biggestTurn(plan, a)).toBeLessThan(0.2);
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 0.5).get(a)!.yaw - Math.PI / 2))).toBeLessThan(0.01);
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 1).get(a)!.yaw - Math.PI))).toBeLessThan(0.01);
  });
});

describe('aircraft waypoints (T9)', () => {
  it('places aircraft and their waypoints at a height over the ground, and they climb and bank', () => {
    // The ground is 5 m up: clicks land on it there.
    setTerrain(() => 5, 1);
    st().setKind('f-16c');
    st().click(at(0, 0, 5), null);
    const jet = st().selected!;
    expect(st().plan.figures[0].keys[0].y).toBeCloseTo(305);
    st().setTool('waypoints');
    st().click(at(0, 0, 5), jet);
    st().click(at(3000, 0, 5), null);
    st().setAirHeight(1500);
    st().click(at(3000, 3000, 5), null);
    st().finish();
    const r = st().plan.arrows[0];
    expect(r.points.map((p) => Math.round(p.y))).toEqual([305, 305, 1505]);
    const plan = timed(60);
    // Climbing on the second leg, level on the first, banked right round the corner.
    expect(posesAt(plan, 0, 0.25).get(jet)!.pitch ?? 0).toBeCloseTo(0, 3);
    expect(posesAt(plan, 0, 0.8).get(jet)!.pitch!).toBeGreaterThan(0.2);
    expect(posesAt(plan, 0, 3000 / (3000 + Math.hypot(3000, 1200))).get(jet)!.roll!).toBeGreaterThan(0.2);
    expect(biggestTurn(plan, jet, 1000)).toBeLessThan(0.1);
    // A waypoint's height changed afterwards, over the ground under it.
    st().setPointHeight(r.id, 1, 800);
    expect(st().plan.arrows[0].points[1].y).toBeCloseTo(805);
    // Each waypoint in the air has a line down to the ground.
    const scene = new BoardScene();
    const view = { step: 0, u: 0, selected: null, draft: null, cursor: null, placing: null, instanced: true };
    const withGround = scene.build(st().plan, view).lines.count;
    setTerrain(null, 2);
    expect(withGround).toBeGreaterThan(scene.build(st().plan, view).lines.count);
  });
});

describe('turrets that keep looking (T2)', () => {
  const worldAim = (p: { yaw: number; turret?: number }) => wrapAngle(p.yaw + (p.turret ?? 0));
  const bearing = (p: { x: number; z: number }, q: { x: number; z: number }) => Math.atan2(q.x - p.x, -(q.z - p.z));

  it('keeps a turret on a point while the tank drives round, turning there at its speed', () => {
    const t = place('mbt', 0, 0);
    route(t, [60, 0], [60, 60]);
    st().select(t);
    st().startAim('turret');
    const target = at(0, -200);
    st().click(target, null);
    expect(st().plan.figures[0].aims).toEqual([{ what: 'turret', t: 0, at: target }]);
    const plan = timed(30);
    for (const u of [0.3, 0.6, 0.95]) {
      const p = posesAt(plan, 0, u).get(t)!;
      expect(Math.abs(wrapAngle(worldAim(p) - bearing(p, target)))).toBeLessThan(0.02);
    }
    // Before (keyframes only): the turret kept its angle to the hull and swung off the point as the hull turned.
    expect(Math.abs(posesAt(plan, 0, 0.95).get(t)!.turret!)).toBeGreaterThan(1);
  });

  it('turns a turret onto a new point at its own speed, and holds the angle to the hull when let go', () => {
    const t = place('mbt', 0, 0);
    st().select(t);
    st().startAim('turret');
    // Straight behind: half a turn.
    st().click(at(0, 100), null);
    const plan = timed(20);
    let prev = posesAt(plan, 0, 0).get(t)!.turret ?? 0;
    let fastest = 0;
    for (let i = 1; i <= 200; i++) {
      const v = posesAt(plan, 0, i / 200).get(t)!.turret ?? 0;
      fastest = Math.max(fastest, Math.abs(wrapAngle(v - prev)) / (20 / 200));
      prev = v;
    }
    // About 40 degrees a second at most (the ease peaks at one and a half times the mean).
    expect(fastest).toBeLessThan(0.7 * 1.6);
    expect(Math.abs(wrapAngle((posesAt(plan, 0, 0.5).get(t)!.turret ?? 0) - Math.PI))).toBeLessThan(0.01);
  });

  it('holds the angle to the hull from where the turret is let go, while the hull turns on', () => {
    const t = place('mbt', 0, 0);
    route(t, [0, 50], [50, 50], [50, 0]);
    st().select(t);
    st().startAim('turret');
    st().click(at(0, -300), null);
    st().setStep(0);
    usePlanStore.setState({ plan: timed(20) });
    // Let go at 12 s (on the second leg): from then on the turret turns with the hull.
    st().setScrub(12);
    st().releaseAim(t, 'turret');
    st().setScrub(null);
    const plan = st().plan;
    const at12 = posesAt(plan, 0, 0.6).get(t)!.turret!;
    const later = posesAt(plan, 0, 0.95).get(t)!;
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 0.7).get(t)!.turret! - at12))).toBeLessThan(0.01);
    expect(Math.abs(wrapAngle(later.turret! - at12))).toBeLessThan(0.01);
    // The hull has turned since (third leg, heading -z), so the turret no longer points at the old point.
    expect(Math.abs(wrapAngle(later.yaw))).toBeLessThan(0.05);
  });

  it('keys the angle to the hull when aiming is set to keep it', () => {
    const t = place('mbt', 0, 0);
    route(t, [60, 0], [60, 60]);
    st().setAimHold(false);
    st().select(t);
    st().startAim('turret');
    st().click(at(-100, 0), null);
    const f = st().plan.figures[0];
    expect(f.aims).toBeUndefined();
    expect(f.tracks?.turret?.[0].v).toBeCloseTo(-Math.PI / 2);
    const plan = timed(30);
    expect(posesAt(plan, 0, 0.3).get(t)!.turret).toBeCloseTo(posesAt(plan, 0, 0.95).get(t)!.turret!);
  });
});

describe('shooting, impacts and throws (T3)', () => {
  it('fires bursts at the attack arrow, the same shots for everyone, and a soldier turns to face it', () => {
    const a = place('soldier', 0, 0);
    st().setArrowStyle('attack');
    st().setTool('waypoints');
    st().click(at(0, 0), a);
    st().click(at(30, 0), null);
    st().finish();
    const plan = timed(10);
    const now = (u: number) => fireEffects(plan, 0, u * 10, posesAt(plan, 0, u));
    expect(now(0)).toEqual([]);
    // Each round: a flash at the muzzle, then a tracer, then an impact near the target.
    const first = shotTime(SMALL_ARMS, 0);
    expect(now(first / 10 + 0.001).map((e) => e.kind)).toContain('flash');
    const kinds = new Set<string>();
    for (let i = 1; i < 100; i++) for (const e of now(i / 100)) kinds.add(e.kind);
    expect([...kinds].sort()).toEqual(['flash', 'impact', 'tracer']);
    for (let i = 1; i < 100; i++)
      for (const e of now(i / 100))
        if (e.kind === 'impact') {
          expect(Math.hypot(e.at.x - 30, e.at.z)).toBeLessThan(SMALL_ARMS.spread + 0.01);
        }
    // The same plan and moment: the same shots, on any machine.
    expect(JSON.stringify(now(0.437))).toBe(JSON.stringify(fireEffects(readPlan(JSON.stringify(plan)), 0, 4.37, posesAt(plan, 0, 0.437))));
    // Standing, it turns to what it shoots at (+x) instead of facing where it was set.
    expect(Math.abs(wrapAngle(posesAt(plan, 0, 0.1).get(a)!.yaw - Math.PI / 2))).toBeLessThan(0.01);
    // The board draws it while it plays.
    const scene = new BoardScene();
    const view = { step: 0, u: 0, selected: null, draft: null, cursor: null, placing: null, instanced: true };
    const still = scene.build(plan, view).tris.count;
    let most = 0;
    for (let i = 1; i < 50; i++) most = Math.max(most, scene.build(plan, { ...view, u: i / 50, moment: (i / 50) * 10 }).tris.count);
    expect(most).toBeGreaterThan(still);
  });

  it('turns a tank turret onto what it shoots at', () => {
    const t = place('mbt', 0, 0);
    st().setArrowStyle('attack');
    st().setTool('waypoints');
    st().click(at(0, 0), t);
    st().click(at(80, 0), null);
    st().finish();
    const plan = timed(10);
    expect(posesAt(plan, 0, 0.001).get(t)!.turret ?? 0).toBeLessThan(0.05);
    expect(posesAt(plan, 0, 0.9).get(t)!.turret!).toBeCloseTo(Math.PI / 2, 2);
  });

  it('keeps thrown utility in the air until it lands', () => {
    st().setGame('cs2');
    const a = place('soldier', 0, 0);
    st().setKind('cs2-smoke');
    st().setTool('throw');
    st().click(at(0, 0), a);
    st().click(at(400, 0), null);
    const plan = timed(10);
    const smoke = plan.figures.find((f) => f.kind === 'cs2-smoke')!.id;
    // Editing (the step's start) shows where it lands; playing, it is not there until it has.
    expect(posesAt(plan, 0, 0).has(smoke)).toBe(true);
    expect(posesAt(plan, 0, 0.01).has(smoke)).toBe(false);
    expect(throwEffects(plan, 0, 0.1).map((e) => e.kind)).toEqual(['shell']);
    expect(posesAt(plan, 0, 1).has(smoke)).toBe(true);
  });
});

describe('a shared board (one synced clock)', () => {
  it('plays the same turns, aims and shots for a member who got the plan as operations, late, twice and over a file', () => {
    const t = place('mbt', 0, 0);
    route(t, [60, 0], [60, 60]);
    st().select(t);
    st().startAim('turret');
    st().click(at(0, -200), null);
    const s = place('soldier', 10, 10);
    st().setArrowStyle('attack');
    st().setTool('waypoints');
    st().click(at(10, 10), s);
    st().click(at(40, 40), null);
    st().finish();
    const host = timed(20);
    // The member: everything the host did as operation batches, each applied once even when it arrives twice.
    const ops = diffPlans(emptyPlan('battlefield', gamePreset('battlefield').teams), host);
    let member = applyOps(emptyPlan('battlefield', gamePreset('battlefield').teams), ops);
    member = applyOps(member, ops);
    const fromFile = readPlan(JSON.stringify(host));
    for (const time of [0.5, 3.3, 7.25, 12, 19.9]) {
      const u = time / 20;
      const want = JSON.stringify([...posesAt(host, 0, u)]);
      expect(JSON.stringify([...posesAt(member, 0, u)])).toBe(want);
      expect(JSON.stringify([...posesAt(fromFile, 0, u)])).toBe(want);
      expect(JSON.stringify(fireEffects(member, 0, time, posesAt(member, 0, u)))).toBe(JSON.stringify(fireEffects(host, 0, time, posesAt(host, 0, u))));
    }
  });
});
