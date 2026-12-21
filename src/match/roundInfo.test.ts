import { describe, expect, it } from 'vitest';
import { mayHaveRounds, roundEndKind, roundPlan } from './roundInfo';
import { ACTION, PREP, SIEGE_GAP, synthRounds, type SynthRound } from './roundsSynth';

/** 0 and 1: the team that wins; the reason by turns. */
const won = (s: string): SynthRound[] => [...s].map((c, i) => ({ won: c === '-' ? null : (Number(c) as 0 | 1), reason: c === '-' ? 'draw' : i % 2 ? 'time' : 'elimination' }));

describe('the rounds as the table tells them', () => {
  for (const shape of ['cs2', 'siege'] as const) {
    it(`${shape}: order, winner, score, the swap and overtime, without a match summary`, () => {
      // First to three, halves of three, overtime from the seventh.
      const d = synthRounds(shape, [{ name: 'fox-bear', half: 3, ot: 3, rounds: won('00111001') }]);
      const plan = roundPlan(d)!;
      expect(plan.ownSessions).toBe(shape === 'cs2');
      expect(plan.rounds.map((r) => r.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      const m = plan.matches[0];
      expect(m.teams).toEqual(['Foxes', 'Bears']);
      expect(plan.rounds.map((r) => r.score)).toEqual([[1, 0], [2, 0], [2, 1], [2, 2], [2, 3], [3, 3], [4, 3], [4, 4]]);
      expect(plan.rounds[3].before).toEqual([2, 1]);
      if (shape === 'cs2') {
        // The colour is the side's that won: the Foxes are T before the swap, CT after it.
        expect(plan.rounds.map((r) => d.teamLabels[r.winner])).toEqual(['T', 'T', 'CT', 'T', 'T', 'CT', 'CT', 'T']);
      }
      expect(plan.rounds.map((r) => r.swap)).toEqual([false, false, false, true, false, false, false, false]);
      expect(plan.rounds.map((r) => r.overtime)).toEqual([false, false, false, false, false, false, true, true]);
      expect(plan.rounds.map((r) => roundEndKind(r.reason))).toEqual(['elimination', 'time', 'elimination', 'time', 'elimination', 'time', 'elimination', 'time']);
    });
  }

  it('the preparation ends where the action starts; a Siege round is a stretch of its match', () => {
    const d = synthRounds('siege', [{ name: 'a', rounds: won('01') }]);
    const [one, two] = roundPlan(d)!.rounds;
    expect([one.start, one.live, one.end]).toEqual([0, PREP, PREP + ACTION]);
    expect(two.start).toBe(PREP + ACTION + SIEGE_GAP);
    expect(two.session).toBe(one.session);
  });

  it('kills, first kill, plant and site, and each player’s kills and deaths', () => {
    for (const shape of ['cs2', 'siege'] as const) {
      const d = synthRounds(shape, [{ name: 'a', rounds: [{ won: 0, reason: 'bomb', site: 'B', plant: true, kills: [[1, 6], [1, 7], [8, 1]] }, ...won('1')] }]);
      const r = roundPlan(d)!.rounds[0];
      expect(r.marks.map((x) => x.kind)).toEqual(['kill', 'kill', 'kill', 'plant']);
      expect([d.personLabels[r.first!.killer], r.first!.victim]).toEqual(['P1', 'P6']);
      expect(r.site).toBe('B');
      expect(r.people.get(1)).toEqual([2, 1]);
      expect(r.people.get(6)).toEqual([0, 1]);
    }
  });

  it('rows of nobody (a bullet hole, a gadget) are no third team', () => {
    const d = synthRounds('siege', [{ name: 'a', half: 2, rounds: won('0011') }]);
    d.teamLabels.push('-1');
    d.personLabels.push('');
    for (let i = 5; i < d.count; i += 45) {
      d.teamId![i] = 2;
      d.personId![i] = 10;
      d.attrs.find((a) => a.name === 'won')!.data[i] = NaN;
    }
    const plan = roundPlan(d)!;
    expect(plan.rounds.map((r) => r.score)).toEqual([[1, 0], [2, 0], [2, 1], [2, 2]]);
    expect(plan.rounds.map((r) => r.swap)).toEqual([false, false, true, false]);
    expect(plan.matches[0].teams).toEqual(['Foxes', 'Bears']);
  });

  it('says nothing it does not know: no winner column, a round missing, a recording from the middle', () => {
    const plan = roundPlan(synthRounds('cs2', [{ name: 'a', rounds: [{}, {}] }]))!;
    expect(plan.rounds.map((r) => [r.winner, r.draw, r.reason, r.score])).toEqual([[-1, false, '', null], [-1, false, '', null]]);
    // Round 2 is not in the file: who won the third is known, the score from there on is not.
    const d = synthRounds('siege', [{ name: 'a', rounds: won('0011') }]);
    const round = d.attrs.find((a) => a.name === 'round')!;
    for (let i = 0; i < round.data.length; i++) if (round.data[i] === 2) round.data[i] = NaN;
    const gap = roundPlan(d)!;
    expect(gap.rounds.map((r) => r.number)).toEqual([1, 3, 4]);
    expect(gap.rounds.map((r) => r.score)).toEqual([[1, 0], null, null]);
    expect(gap.rounds[1].winner).toBe(1);
  });

  it('a draw counts for nobody', () => {
    const plan = roundPlan(synthRounds('cs2', [{ name: 'a', rounds: won('0-1') }]))!;
    expect(plan.rounds.map((r) => [r.draw, r.score])).toEqual([[false, [1, 0]], [true, [1, 0]], [false, [1, 1]]]);
  });

  it('several matches: each match its own rounds', () => {
    for (const shape of ['cs2', 'siege'] as const) {
      const plan = roundPlan(synthRounds(shape, [{ name: 'one', rounds: won('000') }, { name: 'two', rounds: won('11') }]))!;
      expect(plan.matches.map((m) => [m.id, m.rounds.length])).toEqual([['one', 3], ['two', 2]]);
      expect(plan.rounds.map((r) => r.score)).toEqual([[1, 0], [2, 0], [3, 0], [0, 1], [0, 2]]);
    }
  });

  it('a game without rounds has none: the outcome contract says round 1 throughout', () => {
    const d = synthRounds('siege', [{ name: 'a', rounds: won('0') }, { name: 'b', rounds: won('1') }]);
    expect(mayHaveRounds(d)).toBe(false);
    expect(roundPlan(d)).toBeNull();
  });

  it('knows Siege’s own words for an end', () => {
    expect(['defuser disabled', 'defuser detonated', 'elimination after plant', 'time', 'something'].map(roundEndKind)).toEqual(['defuse', 'bomb', 'elimination', 'time', null]);
  });
});
