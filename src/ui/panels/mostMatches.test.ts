import { describe, expect, it } from 'vitest';
import { mostMatchesMap } from './mostMatches';

describe('the start row "All n matches on a map" (R3-3)', () => {
  it('adds a map up over its modes and picks the biggest', () => {
    const g = [
      { game: 'g1', map: 'Valley', count: 3 },
      { game: 'g1', map: 'Harbour', count: 4 },
      { game: 'g1', map: 'Valley', count: 2 },
    ];
    expect(mostMatchesMap(g)).toEqual({ game: 'g1', map: 'Valley', count: 5 });
  });
  it('keeps one map name of two games apart', () => {
    expect(
      mostMatchesMap([
        { game: 'a', map: 'Normandy', count: 2 },
        { game: 'b', map: 'Normandy', count: 3 },
      ]),
    ).toEqual({ game: 'b', map: 'Normandy', count: 3 });
  });
  it('says nothing for one match or no map name', () => {
    expect(
      mostMatchesMap([
        { game: 'a', map: 'X', count: 1 },
        { game: 'a', map: null, count: 9 },
      ]),
    ).toBeNull();
  });
});
