/**
 * Who sees what before the round, for the games whose players see their own
 * side's units only (War Thunder, Arma 3, Arma Reforger, IL-2): each group
 * for its own side, each place by the reader's rule (`vis`, `fog.ts`). DCS
 * has rules of its own (`dcsFog.ts`).
 */

import type { MissionPlace, MissionState } from './index';

/**
 * Every group its own side's; places as `place` says (undefined: everyone's,
 * [] the mission maker's, else those sides'); the rules' codes on the
 * mission (`MissionState.visibility`).
 */
export function ownSideFog(m: MissionState, rules: string[], place: (p: MissionPlace) => string[] | undefined): MissionState {
  for (const g of m.groups) if (g.vis === undefined) g.vis = [g.side];
  for (const p of m.places) if (p.vis === undefined) p.vis = place(p);
  for (const l of m.lines ?? []) if (l.vis === undefined) l.vis = l.side ? [l.side] : undefined;
  m.visibility = rules;
  return m;
}
