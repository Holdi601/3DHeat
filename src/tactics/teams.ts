/**
 * The board's sides and squads. A plan has any number of teams (sides); a
 * team may have squads, each drawn in its own shade of the team's colour -
 * lighter and darker by turns - so Blue's Alpha and Bravo tell apart and
 * both still read as Blue. A squad is a team with a `parent`: what is the
 * side for fog of war, a debrief and a mission file is its parent.
 */

import type { Plan, PlanTeam } from './plan';

type Rgb = [number, number, number];

/** The side a team or squad is on: a squad's parent, else the team itself. */
export function sideOf(plan: Pick<Plan, 'teams'>, team: string): string {
  return plan.teams.find((t) => t.id === team)?.parent ?? team;
}

/** The plan's sides: its teams that are no squad. */
export function sidesOf(plan: Pick<Plan, 'teams'>): PlanTeam[] {
  return plan.teams.filter((t) => !t.parent);
}

/** A team's squads, in order. */
export function squadsOf(plan: Pick<Plan, 'teams'>, team: string): PlanTeam[] {
  return plan.teams.filter((t) => t.parent === team);
}

const mix = (c: Rgb, to: number, k: number): Rgb => c.map((x) => Math.max(0, Math.min(1, x + (to - x) * k))) as Rgb;

/** The `i`th squad's shade of a team colour: lighter, darker, a little lighter still, darker still, ... never the colour itself. */
export function squadShade(base: Rgb, i: number): Rgb {
  const n = Math.floor(i / 2);
  return i % 2 === 0 ? mix(base, 1, Math.min(0.75, 0.3 + 0.15 * n)) : mix(base, 0, Math.min(0.7, 0.3 + 0.13 * n));
}

/** Colours for new sides beyond the game's own, far from each other and from blue and red. */
export const SIDE_COLOURS: Rgb[] = [
  [0.35, 0.8, 0.4],
  [0.95, 0.75, 0.25],
  [0.7, 0.45, 0.95],
  [0.25, 0.8, 0.85],
  [0.98, 0.55, 0.2],
  [0.95, 0.45, 0.75],
  [0.6, 0.6, 0.6],
  [0.55, 0.35, 0.2],
];

/** A colour for a new side: the first of `SIDE_COLOURS` no side has yet (by closeness), else one by the count. */
export function nextSideColour(plan: Pick<Plan, 'teams'>): Rgb {
  const used = sidesOf(plan).map((t) => t.color);
  const near = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.2;
  return SIDE_COLOURS.find((c) => !used.some((u) => near(u, c))) ?? SIDE_COLOURS[used.length % SIDE_COLOURS.length];
}

/** Squad names in order: Alpha, Bravo, Charlie, ... then numbers. */
export const SQUAD_NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima'];

/** The next free squad name of a team. */
export function nextSquadName(plan: Pick<Plan, 'teams'>, team: string): string {
  const taken = new Set(squadsOf(plan, team).map((t) => t.name));
  return SQUAD_NAMES.find((n) => !taken.has(n)) ?? `${squadsOf(plan, team).length + 1}`;
}

/** How many things on the board are a team's (or one of its squads'): figures, arrows, areas and tasks. */
export function teamUse(plan: Plan, team: string): number {
  const of = new Set([team, ...squadsOf(plan, team).map((t) => t.id)]);
  return plan.figures.filter((f) => of.has(f.team)).length + plan.arrows.filter((a) => of.has(a.team)).length + plan.areas.filter((a) => of.has(a.team)).length + (plan.tasks ?? []).filter((x) => of.has(x.team)).length;
}
