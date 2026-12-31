/** Several matches loaded together run on one clock: a unit's track at a time is its track in the match shown. */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { showTeamsOf } from '../../data/sessionTeams';
import { personAt, thereAt, trackStart, tracksShown, unitsOf } from './units';

/** Ada in two battles, each life a track of its own: "Ada #1" 0-100 s and "Ada #2" 120-200 s in the first, "Ada #3" 50-300 s in the second. */
function battles(): Dataset {
  const lives = [
    { p: 0, m: 0, from: 0, to: 100 },
    { p: 1, m: 0, from: 120, to: 200 },
    { p: 2, m: 1, from: 50, to: 300 },
    { p: 3, m: 1, from: 0, to: 300 },
  ];
  const rows = lives.flatMap((l) => Array.from({ length: (l.to - l.from) / 5 + 1 }, (_, i) => ({ ...l, t: l.from + 5 * i }))).sort((a, b) => a.t - b.t);
  const n = rows.length;
  const players = ['Ada', 'Ben'];
  return {
    id: 'battles',
    name: 'battles',
    count: n,
    px: Float32Array.from(rows, (r) => r.t),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['Ada #1', 'Ada #2', 'Ada #3', 'Ben #4'],
    personShared: null,
    personTeam: Uint16Array.of(0, 0, 0, 1),
    personSlot: Uint16Array.of(0, 1, 2, 0),
    teamSizes: Uint32Array.of(3, 1),
    teamId: Uint16Array.from(rows, (r) => (r.p === 3 ? 1 : 0)),
    teamLabels: ['red', 'blue'],
    sessionId: Uint32Array.from(rows, (r) => r.m),
    sessionLabels: ['first', 'second'],
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 300, maxY: 1, maxZ: 1 },
    timeRange: [0, 300],
    attrs: [{ name: 'player', kind: 'category', categories: players, data: Uint32Array.from(rows, (r) => (r.p === 3 ? 1 : 0)), min: 0, max: 1 }],
    warnings: [],
  } as unknown as Dataset;
}

describe('a unit in several matches', () => {
  it('is followed on its track of the match shown', () => {
    const d = battles();
    const u = unitsOf(d).units.find((x) => x.persons.length === 3)!;
    expect(u.persons).toEqual([0, 2, 1]);
    const at = (session: number) => {
      showTeamsOf(d, session);
      return [20, 80, 150, 250].map((t) => personAt(u, t));
    };
    expect(at(0)).toEqual([0, 0, 1, 1]);
    expect([thereAt(u, 80), thereAt(u, 110), thereAt(u, 250)]).toEqual([true, false, false]);
    expect(at(1)).toEqual([2, 2, 2, 2]);
    expect([tracksShown(u).persons, trackStart(u, 2), thereAt(u, 20)]).toEqual([[2], 50, false]);
    // Every match at once: all its tracks, as before.
    showTeamsOf(d, -1);
    expect(tracksShown(u).persons).toEqual([0, 2, 1]);
  });
});
