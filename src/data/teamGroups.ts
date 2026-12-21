/**
 * Teams or sides: in a game of rounds the two teams change ends at half-time,
 * so a picture by team mixes attack and defence, and one by side mixes the two
 * teams. The data comes grouped one way (CS2's rows say T and CT, Siege's say
 * which team); this puts the rows together the other way, and back. The two
 * colours stay the same two; on sides the first is attack where the data does
 * not name its sides itself.
 */

import type { RoundPlan } from '../match/roundInfo';
import { roleOf, roundPlanSteps } from '../match/roundInfo';
import { deriveFrom, rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { roundNumberColumn } from './outcome';
import type { SliceJob } from './slices';
import { dataTeamName, groupingOf, regroupSteps, withGrouping, type GroupPart, type Grouping } from './teamSides';

export type By = 'teams' | 'sides';

interface Root {
  /** The rows as they were loaded. */
  d: Dataset;
  plan: RoundPlan;
  /** How they came; 'spawn': by where they start (data/teamSides.ts), neither who they are nor what they play. */
  as: By | 'spawn';
  /** Each way they were put together since, and how they came if that is one of the two. */
  made: Map<By, Grouping>;
  first: Grouping;
  /** The places of the two teams in the labels. */
  pair: [number, number];
}

/** By the positions every dataset of one load shares. */
const roots = new WeakMap<object, Root>();
/** The way a dataset made here is grouped. */
const shown = new WeakMap<object, By>();

/** The one a dataset was made from, unless its teams were put together elsewhere since (the line-up by spawn). */
function known(d: Dataset): Root | null {
  const had = roots.get(d.px);
  return had && [had.first, ...had.made.values()].some((g) => g.fields.teamId === d.teamId) ? had : null;
}

function rootFor(d: Dataset, plan: RoundPlan): Root | null {
  const had = known(d);
  if (had) return had;
  const m = plan.matches.find((x) => x.sides.some((s) => s[0] >= 0));
  if (!m) return null;
  const pair = m.sides.find((s) => s[0] >= 0)!;
  const named = roleOf(d.teamLabels[pair[0]] ?? '') && roleOf(d.teamLabels[pair[1]] ?? '');
  // The same players at the other place after half-time, under names that say no side: lined up by spawn.
  const crossed = plan.matches.length === 1 && m.sides.some((s) => s[0] === pair[1]);
  const as: Root['as'] = named ? 'sides' : crossed ? 'spawn' : 'teams';
  const rowsAre = rowsOf(d);
  return { d: rowsAre, plan, as, first: groupingOf(rowsAre), made: new Map(as === 'spawn' ? [] : [[as, groupingOf(rowsAre)]]), pair: [Math.min(...pair), Math.max(...pair)] };
}

/** The parts the rounds are, first to second as `by` puts them; empty where the data does not say. */
function partsOf({ d, plan }: Root, by: By): { column: string | null; parts: GroupPart[] } {
  const col = plan.ownSessions ? null : roundNumberColumn(d);
  /** The keys a round's number has in its column. */
  const keys = (n: number): number[] => (!col ? [0] : col.kind === 'category' ? col.categories!.flatMap((c, i) => (Number(/\d+/.exec(c)?.[0] ?? NaN) === n ? [i + 1] : [])) : [n + 1]);
  const parts: GroupPart[] = [];
  for (const m of plan.matches) {
    m.rounds.forEach((id, i) => {
      const [a, b] = m.sides[i];
      if (a < 0) return;
      let [first, second] = [a, b];
      if (by === 'sides') {
        const role = roleOf(m.plays[i][0]) ?? (roleOf(m.plays[i][1]) === 'attack' ? 'defence' : roleOf(m.plays[i][1]) ? 'attack' : null);
        if (!role) return;
        if (role === 'defence') [first, second] = [b, a];
      }
      const r = plan.rounds[id];
      for (const round of keys(r.number)) parts.push({ session: Math.max(0, r.session), round, first, second });
    });
  }
  return { column: col?.name ?? null, parts };
}

/** How the rows are grouped now, where both ways are there; null for a game without sides. By team only within one match: another's teams are others. */
export function groupedBy(d: Dataset, plan: RoundPlan | null | undefined): By | null {
  if (!plan || !d.teamId) return null;
  const root = rootFor(d, plan);
  if (!root) return null;
  if (root.as === 'sides' ? root.plan.matches.length !== 1 : !partsOf(root, 'sides').parts.length) return null;
  // By spawn is by side as far as one sees: the click leads to the teams.
  return shown.get(d.teamId) ?? (root.as === 'spawn' ? 'sides' : root.as);
}

/** The rows of `d` put together by team or by side; null where they cannot be. `words`: attack and defence, for data that names neither. */
export function* groupSteps(d: Dataset, by: By, words: readonly [string, string]): SliceJob<Dataset | null> {
  const plan = known(d)?.plan ?? (yield* roundPlanSteps(d));
  const root = plan && rootFor(d, plan);
  if (!root) return null;
  roots.set(d.px, root);
  let g = root.made.get(by);
  if (!g) {
    const teams = root.plan.matches.find((x) => x.sides.some((s) => s[0] >= 0))!.teams;
    const { column, parts } = partsOf(root, by);
    if (!parts.length) return null;
    const called = [parts[0].first, parts[0].second].map((x) => dataTeamName(root.d, parts[0], x)).map((x) => (roleOf(x) ? '' : x));
    const made = yield* regroupSteps(root.d, column, parts, root.pair, [teams[0] || called[0] || '1', teams[1] || called[1] || '2']);
    if (!made) return null;
    root.made.set(by, (g = made));
  }
  // In the language of now: it may have changed since.
  if (by === 'sides' && root.as !== 'sides') {
    const teamLabels = g.fields.teamLabels.slice();
    root.pair.forEach((at, i) => (teamLabels[at] = words[i]));
    g = { ...g, fields: { ...g.fields, teamLabels } };
  }
  if (g.fields.teamId) shown.set(g.fields.teamId, by);
  const next = withGrouping(d, g);
  deriveFrom(next, d);
  return next;
}
