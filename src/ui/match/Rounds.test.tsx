import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { roundPlan } from '../../match/roundInfo';
import { goToRound } from '../../match/roundPlay';
import type { MatchDoc } from '../../match/matchDoc';
import { synthRounds, type SynthRound } from '../../match/roundsSynth';
import { useMatchStore } from '../../state/matchStore';
import { useReplayStore } from '../../state/replayStore';
import { useRoundStore } from '../../state/roundStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { Timeline } from '../Timeline';
import { cardLines, RoundBar, scrollTo, told, wholeMatch } from './Rounds';

const won = (s: string): SynthRound[] => [...s].map((c, i) => ({ won: c === '-' ? null : (Number(c) as 0 | 1), reason: i % 2 ? 'time' : 'elimination' }));

beforeAll(() => {
  vi.stubGlobal('window', globalThis);
});
afterEach(() => useMatchStore.setState({ docs: [] }));

/** Rendered to text, zustand gives a store's first state: it is given the state now. */
function drawn(el: ReactElement): string {
  for (const s of [useStore, useRoundStore, useMatchStore, useReplayStore]) Object.assign(s.getInitialState(), s.getState());
  return renderToStaticMarkup(el);
}

function show(d: Dataset, round = 0) {
  const plan = roundPlan(d)!;
  const s = useStore.getState();
  useRoundStore.setState({ round: null, end: 'next', skip: false, whole: false });
  useStore.setState({ dataset: d, mode: 'team', team: { ...s.team, session: 0 }, timeline: { ...s.timeline, playhead: 0, mode: 'play' } });
  goToRound(plan, plan.rounds[round]);
  return plan;
}

for (const shape of ['cs2', 'siege'] as const)
  describe(`the rounds over the time bar (${shape})`, () => {
    it('one box a round, 24 and overtime too: the winner’s colour, how it ended, the swap and overtime, the one played', () => {
      const n = 33;
      show(synthRounds(shape, [{ name: 'a', half: 12, ot: 3, rounds: won('01'.repeat(17).slice(0, n)) }]), 4);
      const html = drawn(<RoundBar />);
      const boxes = html.match(/<button[^>]*data-round=.*?<\/button>/g)!;
      expect(boxes).toHaveLength(n);
      expect(boxes.filter((b) => b.includes('aria-pressed="true"')).map((b) => /data-round="(\d+)"/.exec(b)![1])).toEqual(['5']);
      expect(boxes.every((b) => b.includes('--won:'))).toBe(true);
      expect(boxes[0]).toContain('data-end="elimination"');
      expect(boxes[1]).toContain('data-end="time"');
      expect(/round-tab[^"]* swap/.test(boxes[12])).toBe(true);
      expect(/round-tab[^"]* ot/.test(boxes[24])).toBe(true);
      expect(boxes.filter((b) => /round-tab[^"]* ot[ "]/.test(b))).toHaveLength(1);
      // The score as the round starts.
      expect(html).toMatch(/data-testid="round-score".*?>2<\/b>.*?>2<\/b>/);
      expect(html).toContain('data-testid="round-skip"');
    });

    it('previous, play and next stand together, then this round again; no Loop and no second way back to the start', () => {
      show(synthRounds(shape, [{ name: 'a', rounds: won('010') }]), 1);
      const html = drawn(<Timeline />);
      const at = ['data-testid="round-prev"', 'class="play" title', 'data-testid="round-next"', 'data-testid="round-again"', 'class="clock"'].map((x) => html.lastIndexOf(x));
      expect(at.every((x) => x > 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(html).toMatch(/data-testid="round-prev".*?<kbd>9<\/kbd>/);
      expect(html).toMatch(/data-testid="round-next".*?<kbd>0<\/kbd>/);
      expect(html).not.toContain('⏮');
      expect(html).not.toContain('Loop');
    });

    it('the time bar is the round, or the whole match', () => {
      const plan = show(synthRounds(shape, [{ name: 'a', rounds: won('010') }]), 1);
      const bar = () => /<input type="range" min="([\d.]+)" max="([\d.]+)"/.exec(drawn(<Timeline />))!.slice(1).map(Number);
      expect(bar()).toEqual([plan.rounds[1].start, plan.rounds[1].end]);
      useRoundStore.getState().patch({ whole: true });
      expect(bar()).toEqual(wholeMatch({ plan, match: plan.matches[0] }));
      expect(bar()[1]).toBe(plan.rounds[2].end);
    });

    it('a box says the score, the winner by name, the reason, the site and the first kill; nothing unknown', () => {
      const d = synthRounds(shape, [{ name: 'a', rounds: [{ won: 0, reason: 'bomb', site: 'B', kills: [[1, 6]], plant: true }, {}] }]);
      const plan = roundPlan(d)!;
      const lines = (i: number) => cardLines(d, plan.matches[0], plan.rounds[i], told(plan.rounds[i], d, []));
      const first = lines(0).join('|');
      for (const x of ['Round 1 of 2', '1 : 0', 'Foxes', 'Bomb exploded', 'B', 'P1', 'P6']) expect(first).toContain(x);
      expect(lines(1)).toEqual(['Round 2 of 2']);
    });

    it('no strip outside the Match tab, nor for data without rounds', () => {
      const d = synthRounds(shape, [{ name: 'a', rounds: won('01') }]);
      show(d);
      useStore.setState({ mode: 'heat-simple' });
      expect(drawn(<RoundBar />)).toBe('');
      useStore.setState({ mode: 'team', dataset: { ...synthRounds('siege', [{ name: 'a', rounds: won('0') }]), id: 'one' } as Dataset });
      expect(drawn(<RoundBar />)).toBe('');
    });
  });

describe('a strip longer than its place', () => {
  it('shows the round played in its middle', () => {
    const strip = { offsetLeft: 150, clientWidth: 200 };
    expect(scrollTo({ offsetLeft: 150 + 400, offsetWidth: 20 }, strip)).toBe(400 - 90);
    // The first rounds: from the left, not from where the strip stands in the bar.
    expect(scrollTo({ offsetLeft: 150 + 80, offsetWidth: 20 }, strip)).toBe(0);
  });
});

describe('a round the table says nothing of', () => {
  it('takes the winner and the reason from the match summary', () => {
    const d = synthRounds('cs2', [{ name: 'a', rounds: [{}, {}] }]);
    const plan = roundPlan(d)!;
    const doc = { match: plan.rounds[0].match, rounds: [{ number: 1, winner: 'CT', reason: 'defuse' }] } as unknown as MatchDoc;
    const k = told(plan.rounds[0], d, [doc]);
    expect([d.teamLabels[k.winner], k.end]).toEqual(['CT', 'defuse']);
    expect(told(plan.rounds[1], d, [doc]).winner).toBe(-1);
  });
});
