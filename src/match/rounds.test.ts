import { describe, expect, it } from 'vitest';
import { matchRounds, roundsOf, sessionsAreRounds, stepRound } from './rounds';

const data = (labels: string[], session = 'roundId') => ({ sessionLabels: labels, sessionId: new Uint32Array(1), roleColumns: { session } });

describe('the rounds of a match (FB12-M5)', () => {
  it('reads CS2-style round sessions "<match> #NN"', () => {
    const r = roundsOf(data(['a-vs-b-m1 #02', 'a-vs-b-m1 #01', 'c-vs-d-m2 #01', 'a-vs-b-m1 #10']))!;
    expect(r.map((x) => [x.match, x.number])).toEqual([
      ['a-vs-b-m1', 2],
      ['a-vs-b-m1', 1],
      ['c-vs-d-m2', 1],
      ['a-vs-b-m1', 10],
    ]);
  });

  it('reads "round 3" and "_r3" labels, and rounds named by the column alone', () => {
    expect(roundsOf(data(['match one round 3', 'match one Round 4']))!.map((x) => x.number)).toEqual([3, 4]);
    expect(roundsOf(data(['m_r3', 'm_r12']))!.map((x) => [x.match, x.number])).toEqual([
      ['m', 3],
      ['m', 12],
    ]);
    expect(roundsOf(data(['x', 'y'], 'round'))!.map((x) => x.number)).toEqual([1, 2]);
  });

  it('is not fooled by sessions that are not rounds', () => {
    expect(sessionsAreRounds(data(['2026-01-01T10:00', 'server b'], 'session'))).toBe(false);
    expect(sessionsAreRounds(data(['a #1', 'b'], 'match'))).toBe(false);
    expect(sessionsAreRounds({ sessionLabels: ['a #1'], sessionId: null, roleColumns: {} })).toBe(false);
  });

  it('steps within the played match, in round order, and stops at its ends', () => {
    const r = roundsOf(data(['a #02', 'a #01', 'b #01', 'a #03']))!;
    expect(matchRounds(r, 0).map((x) => x.session)).toEqual([1, 0, 3]);
    expect(stepRound(r, 1, 1)!.session).toBe(0);
    expect(stepRound(r, 0, 1)!.session).toBe(3);
    expect(stepRound(r, 3, 1)).toBeNull();
    expect(stepRound(r, 1, -1)).toBeNull();
    expect(stepRound(r, 2, 1)).toBeNull();
    // None played: the first going on, the last going back.
    expect(stepRound(r, -1, 1)!.session).toBe(1);
    expect(stepRound(r, -1, -1)!.session).toBe(3);
  });
});
