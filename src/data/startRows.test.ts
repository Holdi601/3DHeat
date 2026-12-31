import { describe, expect, it } from 'vitest';
import type { RowFilterClause } from './rowFilter';
import { cutsStarts } from './startRows';

const m = (...rowFilter: RowFilterClause[]) => ({ sessionId: 'matchFile', personId: 'who', teamId: 'squad', rowFilter });
const set = (column: string): RowFilterClause => ({ column, kind: 'set', values: ['a'] });

describe('cutsStarts', () => {
  it('says a load of every row, or of whole matches or people, has the rows they started from', () => {
    expect(cutsStarts(m(), 1)).toBe(false);
    for (const c of ['matchFile', 'who', 'squad', 'map', 'matchId', 'gameMode', 'round', 'mapSide', 'playerName']) expect(cutsStarts(m(set(c)), 1), c).toBe(false);
    // A clause that keeps everything is none.
    expect(cutsStarts(m({ column: 'time', kind: 'range', min: null, max: null }, { column: 'event', kind: 'set', values: [] }), 1)).toBe(false);
  });

  it('says every k-th row, a stretch of time or some events may lack them', () => {
    expect(cutsStarts(m(), 2)).toBe(true);
    expect(cutsStarts(m({ column: 'time', kind: 'range', min: 60, max: null }), 1)).toBe(true);
    for (const c of ['event', 'weapon', 'alive']) expect(cutsStarts(m(set('map'), set(c)), 1), c).toBe(true);
  });
});
