/**
 * How many of each side are still alive along a match: a line a side, for the
 * Charts bar of the Match tab. Counted from when each unit is there and when
 * it was knocked out (`data/deaths.ts`), at so many moments; a unit is a
 * player or an AI vehicle, never a missile or a shell.
 */

import type { ChartData, ChartEntity } from '../../charts/types';
import { deadAt, type Deaths } from '../../data/deaths';
import { matchOfSession } from '../../data/matchRows';
import type { Dataset } from '../../state/types';
import type { Unit } from '../replay/units';

const STEPS = 80;
/** More units than this are a battle of thousands: its line is not worked out here. */
const MOST = 4000;

export function aliveChart(ds: Dataset, units: readonly Unit[], deaths: Deaths, session: number): ChartData | null {
  if (!deaths.any || !ds.time || !ds.teamId || units.length > MOST) return null;
  const known = session >= 0 && ds.sessionStart && ds.sessionEnd;
  // Several matches on one clock have no one number of players left.
  if (!known && ds.sessionLabels.length > 1) return null;
  const from = known ? ds.sessionStart![session] : ds.timeRange[0];
  const to = known ? ds.sessionEnd![session] : ds.timeRange[1];
  if (!(to > from)) return null;
  const sides = new Map<number, Unit[]>();
  for (const u of units) {
    if (u.kind === 'weapon' || u.decoy || u.team < 0 || !u.spans.some(([a, b]) => a < to && b > from)) continue;
    const list = sides.get(u.team);
    if (list) list.push(u);
    else sides.set(u.team, [u]);
  }
  if (sides.size < 2) return null;
  // The axis runs as the other charts' of a match do: from its start where the matches have one.
  const base = ds.sessionStart ? (known ? from : (ds.sessionStart[0] ?? 0)) : 0;
  const step = (to - from) / STEPS;
  const at = Array.from({ length: STEPS }, (_, k) => from + (k + 0.5) * step);
  const teams = [...sides.keys()].sort((a, b) => a - b);
  // Loaded together, matches run on one clock: a player of two of them is out in one while they play the other.
  const match = matchOfSession(ds, session);
  const alive = (u: Unit, t: number) => u.persons.some((p, k) => u.spans[k][0] <= t && t <= u.spans[k][1] && !deadAt(deaths, p, t, match));
  return {
    kind: 'line',
    series: teams.map((team): ChartEntity => ({ key: `t${team}`, label: ds.teamLabels[team] ?? String(team), team, filter: { kind: 'team', index: team } })),
    groups: at.map((t, k): ChartEntity => ({ key: `${k}`, label: '', filter: { kind: 'time', lo: t - step / 2 - base, hi: t + step / 2 - base, match: !!ds.sessionStart } })),
    values: teams.map((team) => at.map((t) => sides.get(team)!.reduce((n, u) => n + (alive(u, t) ? 1 : 0), 0))),
    format: 'int',
    valueLabel: '',
    axis: { lo: from - base, hi: to - base, label: '', time: true },
    rows: [...sides.values()].reduce((n, l) => n + l.length, 0),
  };
}
