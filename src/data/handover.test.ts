/**
 * What the page could not hand to the view is never counted as sent: it goes again, and it stands on screen with its
 * numbers until it is through (43 battles showed not one unit and nothing said why, 2026-12-21).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handedOver, LONGEST_WAIT_MS, notTaken, untilTaken, useHandover, waitAfter, waitingByKind } from './handover';

const waiting = () => useHandover.getState().waiting;

describe('hand-overs refused', () => {
  beforeEach(() => {
    useHandover.setState({ waiting: {} });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('goes on until it is taken, and stands in the note from the second refusal', async () => {
    const seen: number[] = [];
    let left = 3;
    const got = await untilTaken(
      { key: 'a', kind: 'units', bytes: 100, count: 7 },
      (tries) => {
        seen.push(Object.keys(waiting()).length);
        if (left-- > 0) throw new RangeError('Array buffer allocation failed');
        return `there after ${tries}`;
      },
      () => true,
      () => 0,
    );
    expect(got).toBe('there after 3');
    // Told after the second refusal and the third, gone once it is through.
    expect(seen).toEqual([0, 0, 1, 1]);
    expect(waiting()).toEqual({});
  });

  it('stops, and says nothing any more, once it is no longer wanted', async () => {
    let wanted = true;
    let n = 0;
    const got = await untilTaken(
      { key: 'b', kind: 'heat', bytes: 5 },
      async () => {
        if (++n === 4) wanted = false;
        throw new Error('gone');
      },
      () => wanted,
      () => 0,
    );
    expect(got).toBeUndefined();
    expect(n).toBe(4);
    expect(waiting()).toEqual({});
  });

  it('waits longer after each refusal, never for good', () => {
    expect([1, 2, 3, 4, 20].map(waitAfter)).toEqual([1000, 2000, 4000, LONGEST_WAIT_MS, LONGEST_WAIT_MS]);
  });

  it('sums what waits by kind, units first', () => {
    const e = new Error('x');
    notTaken('h1', { kind: 'heat', count: 0, bytes: 10, sent: 4, tries: 2 }, e);
    notTaken('h2', { kind: 'heat', count: 0, bytes: 20, sent: 0, tries: 5 }, e);
    notTaken('u', { kind: 'units', count: 3346, bytes: 400, sent: 100, tries: 3 }, e);
    expect(waitingByKind(waiting())).toEqual([
      { kind: 'units', count: 3346, bytes: 400, sent: 100, tries: 3 },
      { kind: 'heat', count: 0, bytes: 30, sent: 4, tries: 5 },
    ]);
    handedOver('u');
    expect(Object.keys(waiting())).toEqual(['h1', 'h2']);
  });
});
