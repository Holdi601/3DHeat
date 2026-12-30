import { describe, expect, it } from 'vitest';
import { givenUpPast, MAX_VALUES, valuesKept } from './values';

describe('which text columns a load keeps', () => {
  // The cases of the core's test (native/crates/core/src/build.rs).
  it.each([
    [4096, 1, false, true],
    [4097, 4097 * 64 - 1, false, false],
    [4097, 4097 * 64, false, true],
    [4097, 1, true, true],
    [MAX_VALUES, 1, true, true],
    [MAX_VALUES + 1, Number.MAX_SAFE_INTEGER, true, false],
  ])('%i values over %i rows, by hand: %s -> %s', (values, rows, byHand, kept) => {
    expect(valuesKept(values, rows, byHand)).toBe(kept);
  });

  it('gives up an id part-way, and nothing the end would keep', () => {
    expect(givenUpPast(MAX_VALUES, 0)).toBe(1 << 20);
    expect(givenUpPast(MAX_VALUES, 40_000_000)).toBe(5_000_000);
    expect(givenUpPast(MAX_VALUES, 1e9)).toBe(MAX_VALUES);
    for (const rows of [1, 1e6, 1e7, 1e8, 1e9]) expect(givenUpPast(MAX_VALUES, rows)).toBeGreaterThanOrEqual(Math.min(MAX_VALUES, Math.floor(rows / 64)));
  });
});
