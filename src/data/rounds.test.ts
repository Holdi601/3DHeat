import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { nextRoundAt } from './rounds';

const table = (rounds: boolean, sessionId: Uint32Array | null = null) =>
  ({
    count: 6,
    time: new Float32Array([0, 10, 20, 30, 5, 25]),
    sessionId,
    attrs: rounds ? [{ name: 'round', kind: 'number', data: new Float32Array([1, 1, 2, 2, 1, 3]), min: 1, max: 3 }] : [],
  }) as unknown as Dataset;

describe('nextRoundAt', () => {
  it('gives when the round after a time starts, never for the last', () => {
    const d = table(true);
    expect([0, 10, 20, 25, 30].map((t) => nextRoundAt(d, -1, t))).toEqual([20, 20, 25, Infinity, Infinity]);
  });
  it('keeps sessions apart', () => {
    const d = table(true, new Uint32Array([0, 0, 0, 0, 1, 1]));
    expect([nextRoundAt(d, 0, 10), nextRoundAt(d, 1, 10)]).toEqual([20, 25]);
  });
  it('knows none where the data counts no rounds', () => {
    expect(nextRoundAt(table(false), -1, 0)).toBe(Infinity);
  });
});
