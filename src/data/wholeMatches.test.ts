import { describe, expect, it } from 'vitest';
import { chosenMatches, dateInName, DEFAULT_CHOICE, matchUnits, orderMatches, playersOf, wholeMatchesThatFit, type MatchUnit, type SubsetChoice } from './wholeMatches';

const unit = (id: string, rows: number, day: number, map = 'a', mode = 'x', players: string[] = []): MatchUnit => ({
  id,
  tables: [{ file: new File([], `${id}.parquet`), relativePath: id }],
  rows,
  bytes: rows,
  started: Date.UTC(2026, 10, day),
  map,
  mode,
  players,
});

const choice = (p: Partial<SubsetChoice>): SubsetChoice => ({
  ...DEFAULT_CHOICE,
  ...p,
});

describe('whole matches', () => {
  const units = [unit('m1', 100, 1, 'a'), unit('m2', 100, 2, 'a'), unit('m3', 100, 3, 'b'), unit('m4', 100, 4, 'a'), unit('m5', 100, 5, 'c', 'y', ['Alice'])];

  it('takes as many whole matches as the budget allows, newest first', () => {
    const ordered = orderMatches(units, DEFAULT_CHOICE);
    expect(ordered.map((u) => u.id)).toEqual(['m5', 'm4', 'm3', 'm2', 'm1']);
    const fit = wholeMatchesThatFit(ordered, (rows) => rows <= 250);
    expect(fit).toBe(2);
    expect(chosenMatches(ordered, DEFAULT_CHOICE, fit).map((u) => u.id)).toEqual(['m5', 'm4']);
    expect(wholeMatchesThatFit(ordered, () => false)).toBe(0);
    expect(wholeMatchesThatFit(ordered, () => true)).toBe(5);
  });

  it('orders oldest first, samples reproducibly, spreads across maps', () => {
    expect(orderMatches(units, choice({ order: 'oldest' }))[0].id).toBe('m1');
    const a = orderMatches(units, choice({ order: 'random', seed: 7 })).map((u) => u.id);
    const b = orderMatches(units.slice().reverse(), choice({ order: 'random', seed: 7 })).map((u) => u.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(5);
    const spread = orderMatches(units, choice({ balance: 'maps' })).map((u) => u.map);
    expect(spread.slice(0, 3).sort()).toEqual(['a', 'b', 'c']);
  });

  it('filters by map, mode, dates, player and name; picks by hand', () => {
    expect(orderMatches(units, choice({ filter: { ...DEFAULT_CHOICE.filter, map: 'a' } })).length).toBe(3);
    expect(orderMatches(units, choice({ filter: { ...DEFAULT_CHOICE.filter, mode: 'y' } })).map((u) => u.id)).toEqual(['m5']);
    expect(
      orderMatches(
        units,
        choice({
          filter: {
            ...DEFAULT_CHOICE.filter,
            from: '2026-11-02',
            to: '2026-11-03',
          },
        }),
      ).length,
    ).toBe(2);
    expect(orderMatches(units, choice({ filter: { ...DEFAULT_CHOICE.filter, player: 'ali' } })).map((u) => u.id)).toEqual(['m5']);
    expect(orderMatches(units, choice({ filter: { ...DEFAULT_CHOICE.filter, name: 'M3' } })).map((u) => u.id)).toEqual(['m3']);
    const hand = choice({ order: 'hand', hand: ['m1', 'm3'] });
    expect(chosenMatches(orderMatches(units, hand), hand, 0).map((u) => u.id)).toEqual(['m3', 'm1']);
  });

  it('reads dates from names and players from manifests', () => {
    expect(dateInName('avg_x_RB_Dom2_2026-11-23_04-57-56_ab_server.3dheat')).toBe(Date.UTC(2026, 10, 23, 4, 57, 56));
    expect(dateInName('nothing.parquet')).toBeNull();
    expect(
      playersOf({
        extensions: { eco: { players: { Bob: {}, Eve: {} } } },
        players: ['Ann', { name: 'Zed' }],
      }).sort(),
    ).toEqual(['Ann', 'Bob', 'Eve', 'Zed']);
  });

  it('makes one match a table, with its rows from the counts', () => {
    const picked = [new File(['aa'], 'p_2026-01-02_10-00-00.parquet'), new File(['bbbb'], 'q.parquet')].map((file) => ({ file, relativePath: file.name }));
    const u = matchUnits(picked, [10, 30], 40);
    expect(u.map((x) => [x.id, x.rows])).toEqual([
      ['p_2026-01-02_10-00-00', 10],
      ['q', 30],
    ]);
    expect(u[0].started).toBe(Date.UTC(2026, 0, 2, 10));
    // Without counts, shared by size.
    expect(matchUnits(picked, null, 60).map((x) => x.rows)).toEqual([20, 40]);
  });
});
