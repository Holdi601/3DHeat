import { describe, expect, it } from 'vitest';
import { firstRound, roundsOf, sessionsAreRounds } from './rounds';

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

  it('the first round of a match, from any of its rounds', () => {
    const d = data(['a #02', 'a #01', 'b #02', 'b #03']);
    expect([0, 1, 2, 3, -1].map((s) => firstRound(d, s))).toEqual([1, 1, 2, 2, -1]);
    expect(firstRound(data(['x', 'y'], 'match'), 1)).toBe(1);
  });

  it('is not fooled by sessions that are not rounds', () => {
    expect(sessionsAreRounds(data(['2026-01-01T10:00', 'server b'], 'session'))).toBe(false);
    expect(sessionsAreRounds(data(['a #1', 'b'], 'match'))).toBe(false);
    expect(sessionsAreRounds({ sessionLabels: ['a #1'], sessionId: null, roleColumns: {} })).toBe(false);
  });
});
