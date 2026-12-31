import { describe, expect, it } from 'vitest';
import { appSlices } from './viewSlices';
import { dataKey, useMatchSubset } from '../state/matchSubset';
import { noteOrigin } from '../state/dataOrigin';
import { useStore } from '../state/store';
import { useSessionStore } from './store';
import { synthRounds } from '../match/roundsSynth';
import { DEFAULT_CHOICE } from '../data/wholeMatches';

describe('the matches slice', () => {
  const slice = appSlices(() => null).find((s) => s.key === 'matches')!;

  it("carries the host's choice of whole matches to a member", () => {
    useMatchSubset.setState({ mode: 'auto', choice: DEFAULT_CHOICE });
    slice.apply({
      mode: 'whole',
      choice: {
        ...DEFAULT_CHOICE,
        order: 'hand',
        hand: ['m1', 'm2'],
        balance: 'maps',
        seed: 9,
        count: 3,
        filter: { ...DEFAULT_CHOICE.filter, map: 'avg_x' },
      },
    });
    const s = useMatchSubset.getState();
    expect(s.mode).toBe('whole');
    expect(s.choice).toMatchObject({
      order: 'hand',
      hand: ['m1', 'm2'],
      balance: 'maps',
      seed: 9,
      count: 3,
    });
    expect(s.choice.filter.map).toBe('avg_x');
    // In a session its names are said on once those matches are what is loaded and may go; until then the rest of the choice alone.
    useSessionStore.setState({ state: 'joined', role: 'host', me: 1, members: [] });
    const { hand: _hand, filter, ...others } = s.choice;
    const { from, to } = filter;
    expect(slice.capture()).toEqual({ mode: s.mode, choice: { ...others, filter: { from, to } } });
    const rest = { ...others, filter };
    const of = (n: number) => synthRounds('cs2', Array.from({ length: n }, (_, i) => ({ name: `m${i}`, rounds: [{ won: 0 as const, reason: 'x', kills: [[0, 5]] as [number, number][] }] })));
    const d = of(3);
    noteOrigin(d, { kind: 'made' });
    useStore.setState({ dataset: d });
    useMatchSubset.setState({ loaded: { ids: ['m2', 'm1', 'm3'], key: dataKey(d) } as never });
    expect(slice.capture()).toEqual({ mode: s.mode, choice: s.choice });
    // Other data loaded since: what was loaded then says nothing of it.
    const next = of(2);
    noteOrigin(next, { kind: 'made' });
    useStore.setState({ dataset: next });
    expect(slice.capture()).toEqual({ mode: s.mode, choice: rest });
    useSessionStore.setState({ state: 'off', role: null, me: null });
    useStore.setState({ dataset: null });
    useMatchSubset.setState({ loaded: null });
    // Left out, the member's own stay.
    slice.apply({ mode: 'whole', choice: rest });
    expect(useMatchSubset.getState().choice.hand).toEqual(['m1', 'm2']);
  });

  it('keeps what does not belong', () => {
    useMatchSubset.setState({ mode: 'auto', choice: DEFAULT_CHOICE });
    slice.apply({
      mode: 'everything',
      choice: {
        order: 'biggest',
        balance: 7,
        hand: ['ok', 3],
        seed: -4,
        count: 'many',
        evil: 1,
      },
    });
    const s = useMatchSubset.getState();
    expect(s.mode).toBe('auto');
    expect(s.choice.order).toBe('newest');
    expect(s.choice.balance).toBe('none');
    expect(s.choice.hand).toEqual(['ok']);
    expect(s.choice.seed).toBe(1);
    expect(s.choice.count).toBe(0);
    expect('evil' in s.choice).toBe(false);
  });
});
