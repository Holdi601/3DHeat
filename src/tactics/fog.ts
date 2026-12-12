/**
 * Fog of war for a mission on the board: each side sees the mission the way
 * its players do in the game - its own units, and of the others only what
 * the mission shows them - until the round is over and the debrief reveals
 * everything.
 *
 * Anything on the board may carry `vis`: the ids of the sides (plan teams)
 * that may see it; an empty list is the mission maker's alone (an editor
 * object, a unit hidden on the map), none is everyone's. The plan's own
 * `fog` says whether this applies: on, and not yet revealed.
 *
 * The rule is one rule, applied the same way here and by the session server
 * (native/crates/session/src/fog.rs), so a member is never sent what their
 * side may not see: an object with a `vis` list that does not hold the side
 * is left out, wherever it stands - an entity of a collection, or an item of
 * a list inside the plan's own fields (the mission's groups, its briefings).
 */

import type { Plan } from './plan';
import { sideOf } from './teams';

export interface PlanFog {
  on: boolean;
  /** After the round: everything shown to everyone (the after-action view). */
  reveal?: boolean;
  /** Who opened the mission (the session server's key for them); set by the server. */
  owner?: string;
  /** Sides can no longer be changed by members (the host's choice). */
  locked?: boolean;
}

/** What this viewer sees: the side it plays, and the mission maker view (everything). */
export interface FogView {
  side: string | null;
  maker: boolean;
}

export const NO_VIEW: FogView = { side: null, maker: false };

/** Whether the plan hides anything from anyone just now. */
export function fogActive(plan: Pick<Plan, 'fog'> | null | undefined): boolean {
  return !!plan?.fog?.on && plan.fog.reveal !== true;
}

/** Whether something with `vis` is seen by `side`. */
export function seenBy(vis: readonly string[] | undefined, side: string | null): boolean {
  return !Array.isArray(vis) || (side !== null && vis.includes(side));
}

/** A value with every object whose `vis` leaves `side` out taken out of the lists it stands in (null: the value itself is hidden). */
export function redactValue(v: unknown, side: string | null): unknown {
  if (Array.isArray(v)) {
    let changed = false;
    const out: unknown[] = [];
    for (const x of v) {
      if (x && typeof x === 'object' && !Array.isArray(x) && !seenBy((x as { vis?: string[] }).vis, side)) {
        changed = true;
        continue;
      }
      const r = redactValue(x, side);
      if (r !== x) changed = true;
      out.push(r);
    }
    return changed ? out : v;
  }
  if (v && typeof v === 'object') {
    let out: Record<string, unknown> | null = null;
    for (const [k, x] of Object.entries(v)) {
      const r = redactValue(x, side);
      if (r !== x) {
        out ??= { ...(v as Record<string, unknown>) };
        out[k] = r;
      }
    }
    return out ?? v;
  }
  return v;
}

/** The plan as `view` sees it: itself when nothing is hidden from it. */
export function redactPlan(plan: Plan, view: FogView): Plan {
  if (!fogActive(plan) || view.maker) return plan;
  return redactValue(plan, view.side) as Plan;
}

/** How many figures the view leaves out (for saying so, never for showing them). */
export function hiddenFigureCount(plan: Plan, view: FogView): number {
  if (!fogActive(plan) || view.maker) return 0;
  return plan.figures.filter((f) => !seenBy(f.vis, view.side)).length;
}

/** A `vis` list read from a file or a peer: side ids, or undefined. */
export function readVis(x: unknown): string[] | undefined {
  return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 32) : undefined;
}

export function readFog(x: unknown): PlanFog | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const f = x as Record<string, unknown>;
  if (f.on !== true) return undefined;
  return { on: true, ...(f.reveal === true ? { reveal: true } : {}), ...(typeof f.owner === 'string' && f.owner ? { owner: f.owner } : {}), ...(f.locked === true ? { locked: true } : {}) };
}

/** Sides of the plan a player can pick: those with units on the board, a squad's on its team's side (all sides when none has). */
export function playableSides(plan: Plan): Plan['teams'] {
  const used = new Set(plan.figures.filter((f) => !/base|flag/.test(f.kind)).map((f) => sideOf(plan, f.team)));
  const sides = plan.teams.filter((t) => !t.parent);
  const list = sides.filter((t) => used.has(t.id));
  return list.length ? list : sides;
}
