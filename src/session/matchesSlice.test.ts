import { describe, expect, it } from 'vitest';
import { appSlices } from './viewSlices';
import { useMatchSubset } from '../state/matchSubset';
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
    expect(slice.capture()).toEqual({ mode: s.mode, choice: s.choice });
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
