import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../state/store';
import { parseRoundChoices, useRoundStore } from '../state/roundStore';
import type { Dataset } from '../state/types';
import { roundPlan } from './roundInfo';
import { afterRound, goToRound, matchPlayed, onRoundCarried, openRounds, passRoundEnd, playedRange, readPlayhead, replayRound, roundsNow, runOutOfRound, setSkip, stepPlayedRound } from './roundPlay';
import { ACTION, PREP, SIEGE_GAP, synthRounds } from './roundsSynth';

const LONG = PREP + ACTION;
const rounds = (n: number) => Array.from({ length: n }, () => ({ won: 0 as const }));

beforeAll(() => {
  vi.stubGlobal('window', globalThis);
});

function show(d: Dataset): void {
  roundPlan(d);
  const s = useStore.getState();
  useRoundStore.setState({ round: null, end: 'next', skip: false, whole: false });
  useStore.setState({ dataset: d, mode: 'team', team: { ...s.team, session: 0 }, timeline: { ...s.timeline, playhead: 0, playing: false, reverse: false, speed: 2, mode: 'play' } });
  useStore.getState().seek(0);
}
const now = () => roundsNow()?.round?.number ?? null;
const range = () => {
  const s = useStore.getState();
  return playedRange(s.dataset, s.mode, s.team.session);
};
const head = () => useStore.getState().timeline.playhead;

for (const shape of ['cs2', 'siege'] as const) {
  const gap = shape === 'siege' ? SIEGE_GAP : 0;
  describe(`playing by rounds (${shape})`, () => {
    beforeEach(() => show(synthRounds(shape, [{ name: 'one', rounds: rounds(4) }, { name: 'two', rounds: rounds(2) }])));

    it('the time bar is the round on; a step changes the round and the time, and nothing else', () => {
      expect(now()).toBe(1);
      expect(range()).toEqual([0, LONG]);
      const before = useStore.getState();
      before.setPlaying(true);
      const camera = before.camera;
      expect(stepPlayedRound(1)).toBe(true);
      expect(now()).toBe(2);
      expect(head()).toBe(LONG + gap);
      expect(range()).toEqual([LONG + gap, 2 * LONG + gap]);
      const s = useStore.getState();
      expect([s.timeline.playing, s.timeline.speed, s.camera === camera]).toEqual([true, 2, true]);
      stepPlayedRound(1);
      stepPlayedRound(1);
      // The match's last: the other match's first is not the next.
      expect(now()).toBe(4);
      expect(stepPlayedRound(1)).toBe(false);
      expect(now()).toBe(4);
    });

    it('skipping the preparation starts at the action, and one click gives the full round back', () => {
      setSkip(true);
      expect(head()).toBe(PREP);
      stepPlayedRound(1);
      expect(head()).toBe(LONG + gap + PREP);
      // The preparation is still there to scrub to.
      expect(range()[0]).toBe(LONG + gap);
      setSkip(false);
      expect(head()).toBe(LONG + gap);
    });

    it('a round’s end: on to the next, the same again, or stop', () => {
      const s = useStore.getState();
      const end = (t: number) => runOutOfRound(s.dataset, 'team', useStore.getState().team.session, t, false);
      const moved: number[] = [];
      onRoundCarried({ before: () => {}, after: (dt) => moved.push(dt) });
      expect(end(LONG + 0.02)).toBeCloseTo(LONG + gap + 0.02, 5);
      expect(now()).toBe(2);
      expect(moved[0]).toBeCloseTo(gap, 5);
      useRoundStore.setState({ end: 'repeat' });
      expect(end(2 * LONG + gap + 0.5)).toBeCloseTo(LONG + gap + 0.5, 5);
      expect(now()).toBe(2);
      useRoundStore.setState({ end: 'stop' });
      expect(end(2 * LONG + gap + 0.5)).toBeNull();
      expect(now()).toBe(2);
      // After the last round of the match nothing follows.
      useRoundStore.setState({ end: 'next' });
      const plan = roundPlan(s.dataset!)!;
      goToRound(plan, plan.rounds[3]);
      expect(end(range()[1] + 0.1)).toBeNull();
      onRoundCarried({ before: () => {}, after: () => {} });
    });

    it('a time sought in another round of the match (an event, the whole-match bar) brings that round', () => {
      useStore.getState().seek(2 * (LONG + gap) + 30);
      expect(now()).toBe(3);
      expect(head()).toBe(2 * (LONG + gap) + 30);
      // In the round on already: it stays.
      useStore.getState().seek(2 * (LONG + gap) + 40);
      expect(now()).toBe(3);
    });

    it('replays the round, playing', () => {
      stepPlayedRound(1);
      useStore.getState().seek(LONG + gap + 50);
      expect(replayRound()).toBe(true);
      expect(head()).toBe(LONG + gap);
      expect(useStore.getState().timeline.playing).toBe(true);
    });

    it('several matches: the rounds shown are those of the match played', () => {
      const plan = roundPlan(useStore.getState().dataset!)!;
      const two = plan.rounds.find((r) => r.match === 'two')!;
      goToRound(plan, two);
      expect(matchPlayed(plan, useStore.getState().team.session).id).toBe('two');
      expect(matchPlayed(plan, useStore.getState().team.session).rounds).toHaveLength(2);
      expect(stepPlayedRound(-1)).toBe(false);
    });

    it('a page in the background passes the end on the session’s timer', () => {
      passRoundEnd(LONG + 1);
      expect(now()).toBe(1);
      useStore.getState().setPlaying(true);
      passRoundEnd(LONG - 1);
      expect(now()).toBe(1);
      passRoundEnd(LONG + 1);
      expect(now()).toBe(2);
    });
  });
}

describe('opening the figure replay', () => {
  const d = () => synthRounds('cs2', [{ name: 'one', rounds: rounds(4) }]);
  // The engine's playhead, held in the range played as its frames do.
  let head = 0;
  beforeEach(() => {
    readPlayhead(() => head);
  });
  afterEach(() => readPlayhead(() => useStore.getState().timeline.playhead));

  it('is in the round the time stands in, also where the rounds are worked out a moment later', () => {
    for (const late of [false, true]) {
      const set = d();
      if (!late) roundPlan(set);
      const s = useStore.getState();
      useStore.setState({ dataset: set, mode: 'heat-simple', team: { ...s.team, session: 0 }, timeline: { ...s.timeline, playing: false } });
      head = 2 * LONG + 7;
      useStore.getState().setMode('team');
      if (late) {
        // A frame in between holds the time in the round picked so far.
        head = LONG;
        roundPlan(set);
        openRounds();
      }
      expect([now(), useStore.getState().team.session]).toEqual([3, 2]);
      if (late) expect(useStore.getState().timeline.playhead).toBe(2 * LONG + 7);
    }
  });

  it('starts at a round’s start, not at its end, for a match just loaded', () => {
    const set = d();
    roundPlan(set);
    const s = useStore.getState();
    // Loaded with another round as the session: the time is before it.
    useStore.setState({ dataset: set, mode: 'heat-simple', team: { ...s.team, session: 1 }, timeline: { ...s.timeline, playing: false } });
    head = 0;
    useStore.getState().setMode('team');
    expect(now()).toBe(1);
    expect(roundsNow()!.round!.start).toBe(0);
  });
});

describe('time past a round’s end', () => {
  const plan = roundPlan(synthRounds('cs2', [{ name: 'a', rounds: rounds(4) }]))!;
  const m = plan.matches[0];
  it('at a very high speed goes through as many rounds as it takes, back as well', () => {
    expect(afterRound(plan, m, plan.rounds[0], 2 * LONG + 10, false, 'next', false)).toMatchObject({ round: { number: 3 }, time: 2 * LONG + 10 });
    // Played backwards through the start of the third: the second's end.
    expect(afterRound(plan, m, plan.rounds[2], 2 * LONG - 1, true, 'next', false)).toMatchObject({ round: { number: 2 }, time: 2 * LONG - 1 });
    expect(afterRound(plan, m, plan.rounds[0], -1, true, 'next', false)).toBeNull();
  });
  it('a line another viewer moved on already is not moved again', () => {
    const first = afterRound(plan, m, plan.rounds[0], LONG + 0.01, false, 'next', true)!;
    expect(first.time).toBeCloseTo(LONG + PREP + 0.01, 5);
    expect(afterRound(plan, m, plan.rounds[0], first.time, false, 'next', true)!.time).toBe(first.time);
  });
});

it('the choices kept are checked: the full round, then the next, unless said', () => {
  expect(parseRoundChoices(null)).toEqual({ end: 'next', skip: false, whole: false });
  expect(parseRoundChoices('{"end":"loop","skip":1}')).toEqual({ end: 'next', skip: false, whole: false });
  expect(parseRoundChoices('{"end":"stop","skip":true,"whole":true}')).toEqual({ end: 'stop', skip: true, whole: true });
});
