/**
 * Runs the ground router (`groundPath.ts`) for routes about to go on the
 * board or just moved: a few milliseconds at a time between frames, so the
 * view stays smooth while a way round a hill is looked for. Waits for the
 * level's surface to be ready first (a large level's index is built over a
 * few frames when it is first asked).
 */

import { groundProbe, moverOf, routeLegs, type GroundProbe, type Mover, type RiskArea } from './groundPath';
import { shown, type Plan, type PlanArrow } from './plan';
import { routable } from './routeLine';
import { unitsPerMetre } from './timing';

export interface RouteOutcome {
  /** The routes with their legs (and any waypoint it could not reach moved to where it can). */
  arrows: PlanArrow[];
  /** How many could not get all the way. */
  short: number;
}

/** A figure's size in metres, where the board knows its model (set by the store: the model lives with the scene). */
let sizeOf: (kind: string) => { width: number; height: number } | null = () => null;
export function setFigureSize(fn: (kind: string) => { width: number; height: number } | null): void {
  sizeOf = fn;
}

/** The mover for a route's figure, or null when it is not led over the ground. */
export function moverFor(plan: Plan, a: PlanArrow): Mover | null {
  if (!routable(plan, a)) return null;
  const f = plan.figures.find((x) => x.id === a.figure);
  return f ? moverOf(f.kind, sizeOf(f.kind)) : null;
}

/** Whether any of these routes would be led over the ground now (a level to do it on, a unit that drives). */
export function wantsRouting(plan: Plan, arrows: PlanArrow[]): boolean {
  return !!groundProbe() && arrows.some((a) => !!moverFor(plan, a));
}

/**
 * The areas of expected contact on the board, to keep out of where it can, at
 * the plan's risk weight (`Plan.avoidContact`: 0 not at all). Only what the
 * board shows this viewer - the side's own expected contact - never a hidden unit.
 */
export function riskAreas(plan: Plan): RiskArea[] {
  const w = plan.avoidContact ?? 0;
  if (!(w > 0)) return [];
  return plan.areas.filter((a) => a.expected && shown(plan, a)).map((a) => ({ x: a.centre.x, z: a.centre.z, r: a.radius, weight: w }));
}

const SLICE_MS = 8;
const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Waits (a frame at a time, up to `limitMs`) until the level's surface can be asked. */
async function whenReady(p: GroundProbe, limitMs = 60_000): Promise<boolean> {
  const t0 = performance.now();
  while (!p.ready()) {
    if (performance.now() - t0 > limitMs) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

/**
 * Leads the routable ones of `arrows` over the ground, the rest as they are.
 * `progress` hears how far it is (0..1); `cancelled` stops it (then null).
 */
export async function routeArrows(plan: Plan, arrows: PlanArrow[], progress?: (f: number) => void, cancelled?: () => boolean): Promise<RouteOutcome | null> {
  const probe = groundProbe();
  const out: PlanArrow[] = [];
  let short = 0;
  if (!probe) return { arrows, short };
  const todo = arrows.filter((a) => moverFor(plan, a));
  if (todo.length && !(await whenReady(probe))) return { arrows, short };
  const upm = unitsPerMetre(plan);
  const risk = riskAreas(plan);
  let done = 0;
  for (const a of arrows) {
    const m = moverFor(plan, a);
    if (!m || a.points.length < 2) {
      out.push(a);
      continue;
    }
    const gen = routeLegs(probe, m, upm, a.points, risk);
    let t0 = performance.now();
    let r = gen.next();
    while (!r.done) {
      if (performance.now() - t0 > SLICE_MS) {
        progress?.((done + r.value.leg / Math.max(1, r.value.legs)) / todo.length);
        await nextTick();
        if (cancelled?.()) return null;
        t0 = performance.now();
      }
      r = gen.next();
    }
    const res = r.value;
    if (res.short) short++;
    out.push({ ...a, points: res.points, legs: res.legs });
    done++;
    progress?.(done / todo.length);
  }
  return { arrows: out, short };
}
