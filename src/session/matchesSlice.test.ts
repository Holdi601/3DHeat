import { describe, expect, it } from 'vitest';
import { appSlices } from './viewSlices';
import { dataKey, useMatchSubset } from '../state/matchSubset';
import { useStore } from '../state/store';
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
    // Its names are said on once those matches are what is loaded; until then the rest of the choice alone.
    const { hand: _hand, ...rest } = s.choice;
    expect(slice.capture()).toEqual({ mode: s.mode, choice: rest });
    const of = (n: number) => synthRounds('cs2', Array.from({ length: n }, (_, i) => ({ name: `m${i}`, rounds: [{ won: 0 as const, reason: 'x', kills: [[0, 5]] as [number, number][] }] })));
    const d = of(3);
    useStore.setState({ dataset: d });
    useMatchSubset.setState({ loaded: { ids: ['m2', 'm1', 'm3'], key: dataKey(d) } as never });
    expect(slice.capture()).toEqual({ mode: s.mode, choice: s.choice });
    // Other data loaded since: what was loaded then says nothing of it.
    useStore.setState({ dataset: of(2) });
    expect(slice.capture()).toEqual({ mode: s.mode, choice: rest });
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
