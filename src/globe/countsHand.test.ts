import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartCount } from './charts';
import { clearCounts, handOut, useChartCounts } from './countsHand';

const tally = (rows: number) => ({ rows, valued: 0, sum: 0, min: Infinity, max: -Infinity });
const steps = (id: string, ...rows: number[]) => ({ id, kind: 'steps', lo: 0, hi: rows.length, below: false, above: false, tallies: rows.map(tally) }) as unknown as ChartCount;
const now = () => useChartCounts.getState().of;

let frames: Array<() => void> = [];
const frame = () => frames.splice(0).forEach((f) => f());

describe('the charts numbers are handed out', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => void (frames = []));
    clearCounts();
    frames = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('one card a frame, never all at once', () => {
    let most = 0;
    const off = useChartCounts.subscribe((s, p) => void (most = Math.max(most, [...s.of].filter(([id, c]) => p.of.get(id) !== c).length)));
    handOut(['time', 'n0', 'n1', 'c0'].map((id) => steps(id, 1, 2)));
    expect(now().size).toBe(1);
    for (let i = 0; i < 6; i++) frame();
    off();
    expect([...now().keys()]).toEqual(['time', 'n0', 'n1', 'c0']);
    expect(most).toBe(1);
  });

  it('a card with the same numbers is left alone', () => {
    handOut([steps('time', 1, 2), steps('n0', 3)]);
    frame();
    const was = now();
    const told = vi.fn();
    const off = useChartCounts.subscribe(told);
    handOut([steps('time', 1, 2), steps('n0', 3)]);
    expect(told).not.toHaveBeenCalled();
    handOut([steps('time', 1, 2), steps('n0', 4)]);
    frame();
    off();
    expect(told).toHaveBeenCalledTimes(1);
    expect(now().get('time')).toBe(was.get('time'));
    expect(now().get('n0')).toEqual(steps('n0', 4));
  });

  it('a newer answer takes the place of one on its way', () => {
    handOut([steps('time', 1), steps('n0', 1), steps('n1', 1)]);
    handOut([steps('time', 2), steps('n0', 2)]);
    for (let i = 0; i < 5; i++) frame();
    expect([...now()]).toEqual([['time', steps('time', 2)], ['n0', steps('n0', 2)]]);
  });

  it('cleared, nothing comes after', () => {
    handOut([steps('time', 1), steps('n0', 1)]);
    clearCounts();
    frame();
    expect(now().size).toBe(0);
  });
});
