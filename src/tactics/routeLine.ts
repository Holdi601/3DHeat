/**
 * The line an arrow is drawn along, and how thick: a ground route along the
 * way found for it on the level (`groundPath.ts`), a stretch without one laid
 * on the surface; an aircraft's route and a look as drawn. Draped lines are
 * kept per arrow until the level's surface changes.
 */

import { CATALOG } from '../figures/catalog';
import { drape, fittingLegs, groundProbe, groundProbeStamp, moverOf } from './groundPath';
import { gamePreset } from './games';
import { lookOf, type Plan, type PlanArrow, type Vec3 } from './plan';
import { timingStamp, unitsPerMetre } from './timing';

/** Whether an arrow lies on the ground: not an aircraft's, not a look or a throw, not drawn straight on purpose. */
export function onGround(plan: Plan, a: PlanArrow): boolean {
  if (a.straight || a.style === 'look' || a.style === 'throw') return false;
  if (!a.figure) return true;
  const f = plan.figures.find((x) => x.id === a.figure);
  if (!f) return true;
  const d = CATALOG[f.kind]?.domain;
  return d !== 'air' && d !== 'heli' && d !== 'missile';
}

/** Whether a route is one the router leads over the ground: a move of a unit that drives, swims or walks. */
export function routable(plan: Plan, a: PlanArrow): boolean {
  if (a.style !== 'move' || !a.figure || a.straight) return false;
  const f = plan.figures.find((x) => x.id === a.figure);
  return !!f && !!moverOf(f.kind);
}

/** Draped stretches by their ends and the surface they were laid on: an edit copies the plan, its arrows' stretches stay. */
const pieces = new Map<string, Vec3[]>();

const stamp = () => `${timingStamp()}:${groundProbeStamp()}`;

function drapedPiece(a: Vec3, b: Vec3, step: number, upm: number, key: string): Vec3[] {
  const k = `${key}|${a.x},${a.y},${a.z}|${b.x},${b.y},${b.z}|${step}`;
  let hit = pieces.get(k);
  if (!hit) {
    hit = drape([a, b], step, upm);
    if (pieces.size > 4096) pieces.clear();
    pieces.set(k, hit);
  }
  return hit;
}

/**
 * The points an arrow is drawn through: its ground way where found, its
 * stretches laid on the surface otherwise (when it lies on the ground), its
 * points as clicked for the rest. `draft`: the arrow being drawn, its end
 * following the pointer - laid coarser (a couple of dozen samples a stretch),
 * since it is laid anew each frame the pointer moves.
 */
export function routeLine(plan: Plan, a: PlanArrow, draft = false): Vec3[] {
  if (a.points.length < 2 || !onGround(plan, a)) return a.points;
  const legs = fittingLegs(a);
  if (!legs && !groundProbe()) return a.points;
  const key = stamp();
  const upm = unitsPerMetre(plan);
  const step = Math.max(1.5 * upm, baseWidth(plan, a));
  const out: Vec3[] = [];
  for (let i = 0; i + 1 < a.points.length; i++) {
    const p = a.points[i];
    const q = a.points[i + 1];
    const each = draft ? Math.max(step, Math.hypot(q.x - p.x, q.z - p.z) / 24) : step;
    const leg = legs?.[i] ?? (groundProbe() ? drapedPiece(p, q, each, upm, key) : [p, q]);
    out.push(...(i ? leg.slice(1) : leg));
  }
  return out;
}

/** Most an arrow of a unit of each kind is wide, metres: a soldier's route is no tank's road. */
const WIDEST: Record<string, number> = { person: 0.8, ground: 3, sea: 10 };

/** An arrow's ribbon width, plan units: the game's usual (no wider than suits the unit), thinned to three fifths, times its look's. */
export function arrowWidth(plan: Plan, a: PlanArrow): number {
  return baseWidth(plan, a) * lookOf(plan, a).width;
}

/** The usual width of an arrow, before its look: what selection rings and picking go by. */
export function baseWidth(plan: Plan, a: Pick<PlanArrow, 'figure'>): number {
  const preset = gamePreset(plan.game).arrowWidth;
  const f = a.figure ? plan.figures.find((x) => x.id === a.figure) : undefined;
  const d = f ? CATALOG[f.kind]?.domain : undefined;
  const cap = d && WIDEST[d] ? WIDEST[d] * unitsPerMetre(plan) : Infinity;
  return Math.min(preset, cap) * 0.6;
}
