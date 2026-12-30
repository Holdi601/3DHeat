import { describe, expect, it } from 'vitest';
import { placesOf } from './placesList';

const tally = (rows: number) => ({ rows, valued: 0, sum: 0, min: Infinity, max: -Infinity });

describe('the World map places list (R3-5)', () => {
  it('keeps only regions with rows, most first, ties by id', () => {
    expect(placesOf(['FR', 'DE', 'AT', 'BE'], [tally(3), tally(0), tally(9), tally(3)])).toEqual([
      { id: 'AT', rows: 9 },
      { id: 'BE', rows: 3 },
      { id: 'FR', rows: 3 },
    ]);
  });
  it('is empty without rows', () => {
    expect(placesOf(['FR'], [tally(0)])).toEqual([]);
  });
});
