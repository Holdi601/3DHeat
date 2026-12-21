import { describe, expect, it } from 'vitest';
import { roundPlan } from '../match/roundInfo';
import { synthRounds, type SynthRound } from '../match/roundsSynth';
import type { Dataset } from '../state/types';
import { groupedBy, groupSteps, type By } from './teamGroups';
import { lineUpSides, TEAM_RAW, teamMapOf } from './teamSides';

const won = (s: string): SynthRound[] => [...s].map((c) => ({ won: Number(c) as 0 | 1, reason: 'time' }));
const match = (shape: 'cs2' | 'siege') => synthRounds(shape, [{ name: 'fox-bear', half: 2, rounds: won('0011') }]);
const make = (d: Dataset, by: By): Dataset => {
  const g = groupSteps(d, by, ['Angriff', 'Verteidigung']);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value!;
  }
};
/** Per round, which team a player's rows are in once the action starts (CS2 changes the sides while the freeze time of the new half runs). */
const teamsOf = (d: Dataset, person: number) =>
  roundPlan(d)!.rounds.map((r) => {
    const row = Array.from({ length: d.count }, (_, i) => i).find((i) => d.personId![i] === person && d.time![i] >= r.live && d.time![i] <= r.end && (!roundPlan(d)!.ownSessions || d.sessionId![i] === r.session))!;
    return d.teamLabels[d.teamId![row]];
  });

describe('teams or sides', () => {
  it('CS2 says the side a row: put together by team a player stays in one team through the swap', () => {
    const d = match('cs2');
    expect(groupedBy(d, roundPlan(d))).toBe('sides');
    expect(new Set(teamsOf(d, 0)).size).toBe(2);
    const teams = make(d, 'teams');
    expect(groupedBy(teams, roundPlan(teams))).toBe('teams');
    expect(new Set(teamsOf(teams, 0))).toEqual(new Set(['Foxes']));
    expect(new Set(teamsOf(teams, 9))).toEqual(new Set(['Bears']));
    // The places of the two, and so their two colours, stay.
    expect(teams.teamLabels).toHaveLength(d.teamLabels.length);
    // The swap at half-time is still known, from the data's own column.
    expect(roundPlan(teams)!.rounds.map((r) => r.swap)).toEqual([false, false, true, false]);
    expect(roundPlan(teams)!.rounds.map((r) => r.score)).toEqual(roundPlan(d)!.rounds.map((r) => r.score));
  });

  it('Siege says who a team is: put together by side the first is the attack, in every round', () => {
    const d = match('siege');
    expect(groupedBy(d, roundPlan(d))).toBe('teams');
    const sides = make(d, 'sides');
    expect(sides.teamLabels.slice(0, 2)).toEqual(['Angriff', 'Verteidigung']);
    const col = d.attrs.find((a) => a.name.toLowerCase() === 'side')!;
    for (let i = 0; i < d.count; i++) {
      const said = col.categories![col.data[i]];
      if (said) expect(sides.teamId![i], `row ${i}`).toBe(/^att/i.test(said) ? 0 : 1);
    }
  });

  it('goes back to exactly what was loaded, with columns read in between', () => {
    for (const [shape, there, back] of [['cs2', 'teams', 'sides'], ['siege', 'sides', 'teams']] as const) {
      const d = match(shape);
      const other = make(d, there);
      other.attrs.push({ name: 'read later', kind: 'number', data: new Float32Array(d.count), min: 0, max: 0 } as unknown as Dataset['attrs'][number]);
      const home = make(other, back);
      expect(home.teamId).toBe(d.teamId);
      expect(home.teamLabels).toEqual(d.teamLabels);
      expect(home.personTeam).toBe(d.personTeam);
      expect(home.attrs.map((a) => a.name)).toEqual([...d.attrs.map((a) => a.name), 'read later']);
      expect(make(home, there).teamId).toBe(other.teamId);
    }
  });

  it('tells the core the same, round by round, from the data\'s own teams', () => {
    for (const [shape, by] of [['cs2', 'teams'], ['siege', 'sides']] as const) {
      const d = match(shape);
      const made = make(d, by);
      const spec = teamMapOf(made)!;
      const raw = made.attrs.find((a) => a.name === TEAM_RAW)!.data;
      const round = spec.roundColumn ? made.attrs.find((a) => a.name === spec.roundColumn)!.data : null;
      for (let i = 0; i < d.count; i++) {
        const key = round ? Math.round(round[i]) + 1 : 0;
        const part = spec.parts.find((p) => p.session === (d.sessionId?.[i] ?? 0) && p.round === key);
        expect((part?.teams ?? spec.fallback)[raw[i]]).toBe(made.teamId![i]);
      }
    }
  });

  it('teams lined up by where they start get their own names back, and the sides theirs', () => {
    // As a load of rounds with teams by name comes: the Oaks start south, after half-time the Elms do.
    const cs = match('cs2');
    const plan = roundPlan(cs)!;
    const roles = cs.teamLabels;
    const swapped = plan.matches[0].rounds.map((id, i) => ({ session: plan.rounds[id].session, crossed: plan.matches[0].sides[i][0] !== plan.matches[0].sides[0][0] }));
    const team = cs.teamId!.map((t, i) => (swapped.find((s) => s.session === cs.sessionId![i])!.crossed ? 1 - t : t));
    const side = { name: 'side', kind: 'category', data: Uint32Array.from(cs.teamId!), categories: roles.map((r) => (r === 'T' ? 'attack' : 'defense')), min: 0, max: 1 };
    const north = { px: new Float32Array(cs.count), pz: Float32Array.from(cs.teamId!, (t) => t * 100) };
    const d = lineUpSides({ ...cs, ...north, teamId: team, teamLabels: ['Oaks', 'Elms'], roleColumns: { ...cs.roleColumns, team: 'team' }, attrs: [...cs.attrs.filter((a) => !/team.?name|^side$/i.test(a.name)), side] } as unknown as Dataset);
    expect(d.teamLabels.slice(0, 2)).toEqual(['1', '2']);
    expect(groupedBy(d, roundPlan(d))).toBe('sides');
    const teams = make(d, 'teams');
    expect(teams.teamLabels.slice(0, 2).sort()).toEqual(['Elms', 'Oaks']);
    const late = (i: number) => plan.rounds.some((r) => r.session === cs.sessionId![i] && cs.time![i] >= r.live);
    for (let i = 0; i < d.count; i++) if (late(i)) expect(teams.teamLabels[teams.teamId![i]], `row ${i}`).toBe(['Oaks', 'Elms'][team[i]]);
    const sides = make(teams, 'sides');
    expect(sides.teamLabels.slice(0, 2)).toEqual(['Angriff', 'Verteidigung']);
    for (let i = 0; i < d.count; i++) if (late(i)) expect(sides.teamLabels[sides.teamId![i]]).toBe(roles[cs.teamId![i]] === 'T' ? 'Angriff' : 'Verteidigung');
  });

  it('is not offered without sides, nor by team over several matches', () => {
    const d = match('siege');
    const bare = { ...d, attrs: d.attrs.filter((a) => a.name.toLowerCase() !== 'side') } as Dataset;
    expect(groupedBy({ ...bare, px: d.px.slice() }, roundPlan(bare))).toBeNull();
    const two = synthRounds('cs2', [{ name: 'a', half: 1, rounds: won('01') }, { name: 'b', half: 1, rounds: won('01') }]);
    expect(groupedBy(two, roundPlan(two))).toBeNull();
    const siege = synthRounds('siege', [{ name: 'a', half: 1, rounds: won('01') }, { name: 'b', half: 1, rounds: won('01') }]);
    expect(groupedBy(siege, roundPlan(siege))).toBe('teams');
  });
});
