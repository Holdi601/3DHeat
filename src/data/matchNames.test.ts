import { describe, expect, it } from 'vitest';
import { entriesOfMatch } from '../match/matches';
import { shownGames } from '../ui/match/MatchPicker';
import type { GameMatch } from '../match/wtMatch';
import { beginsWithName, bestNamed, hasName } from './matchNames';
import { sessionOfMatch } from './teamSpawns';
import type { Dataset } from '../state/types';

describe('names of one match', () => {
  it('a name with more behind it is of the match, a longer number or word is another', () => {
    expect(beginsWithName('demo1', 'demo1')).toBe(true);
    expect(beginsWithName('demo1 #3', 'demo1')).toBe(true);
    expect(beginsWithName('demo1-round2', 'demo1')).toBe(true);
    expect(beginsWithName('demo10', 'demo1')).toBe(false);
    expect(beginsWithName('mirage', 'mir')).toBe(false);
    expect(beginsWithName('demo1', '')).toBe(false);
    expect(hasName('44_Path_Ranked_PvP_991', '991')).toBe(true);
    expect(hasName('44_Path_Ranked_PvP_1991', '991')).toBe(false);
  });

  it('the match itself before one whose name goes on', () => {
    const e = [{ id: 'cup-2' }, { id: 'cup' }, { id: 'demo10' }];
    expect(entriesOfMatch(e, 'cup')).toEqual([{ id: 'cup' }]);
    expect(entriesOfMatch(e, 'demo1')).toEqual([]);
    expect(entriesOfMatch([{ id: 'm #1' }, { id: 'm #2' }], 'm')).toHaveLength(2);
    expect(bestNamed(['a_7', '7'], (x) => x === '7', (x) => hasName(x, '7'))).toBe('7');
  });

  it('the summary and the objectives shown are the picked match\'s', () => {
    const set = { via: 'column' as const, column: 'match', entries: ['demo10', 'demo1'].map((id, index) => ({ index, id })) } as unknown as Parameters<typeof shownGames>[1];
    const games = [{ match: 'demo1' }, { match: 'demo10' }] as unknown as GameMatch[];
    expect(shownGames(games, set, [0]).map((g) => g.match)).toEqual(['demo10']);
    expect(shownGames(games, set, [1]).map((g) => g.match)).toEqual(['demo1']);
    expect(sessionOfMatch({ sessionLabels: ['demo10', 'demo11'] } as unknown as Dataset, 'demo1')).toBeNull();
    expect(sessionOfMatch({ sessionLabels: ['demo10', 'demo1 #1'] } as unknown as Dataset, 'demo1')).toBe(1);
  });
});
