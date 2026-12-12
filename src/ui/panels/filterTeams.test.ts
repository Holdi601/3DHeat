import { describe, expect, it } from 'vitest';
import { autoMap, applyHints, sideColumns } from '../../data/automap';
import { teamFilterColumn, teamRowTitle } from './FilterPanel';

const ds = (team: string | undefined, labels: string[], attrs: { name: string; kind: 'category' | 'number' }[] = []) =>
  ({ teamLabels: labels, teamId: new Uint32Array(1), roleColumns: team ? { team } : {}, attrs }) as unknown as Parameters<typeof teamFilterColumn>[0];

describe('filters by side or team (FB12-M6)', () => {
  it('offers the team column as a filter row: CS2 CT/T, Siege attack/defence, a battle\'s teams', () => {
    expect(teamFilterColumn(ds('side', ['T', 'CT', '']))).toBe('side');
    expect(teamFilterColumn(ds('team', ['attack', 'defence']))).toBe('team');
    expect(teamRowTitle('side')).toBe('Side');
    expect(teamRowTitle('spawnTeam')).toBe('Side');
    expect(teamRowTitle('team')).toBe('Team');
  });

  it('leaves it out with one group, no team column, or where the column is a filter column of its own', () => {
    expect(teamFilterColumn(ds('side', ['T']))).toBeNull();
    expect(teamFilterColumn({ ...ds('side', ['T', 'CT']), teamId: null } as never)).toBeNull();
    expect(teamFilterColumn(ds('side', ['T', 'CT'], [{ name: 'side', kind: 'category' }]))).toBeNull();
  });

  it('loads the other side and team columns besides the team column, to filter by', () => {
    const columns = ['x', 'y', 'z', 'time', 'player', 'side', 'team', 'weapon', 'event', 'place', 'phase', 'buy', 'hitgroup', 'detail', 'map'];
    const rows = Array.from({ length: 60 }, (_, i) => [
      String(i), String(i * 2), String(i % 7), String(i), `p${i % 10}`, i % 2 ? 'CT' : 'T', i % 2 ? 'Blue' : 'Red', `w${i % 9}`, `e${i % 11}`, `pl${i % 13}`, `ph${i % 3}`, `b${i % 4}`, `h${i % 8}`, `d${i}`, 'de_test',
    ]);
    const numeric = columns.map((c) => ['x', 'y', 'z', 'time'].includes(c));
    const m = autoMap({ columns, rows, numeric });
    const team = m.teamId;
    const other = team === 'side' ? 'team' : 'side';
    expect(m.extra).toContain(other);
    // A converter's own list keeps them too.
    const hinted = applyHints(m, { columns: { teamId: 'side', extra: ['weapon'] } }, columns, numeric);
    expect(hinted.extra).toContain('team');
    expect(hinted.extra).not.toContain('side');
    expect(sideColumns(['side', 'teamSide', 'faction', 'spawnTeam', 'squadName', 'weapon'])).toEqual(['side', 'teamSide', 'faction', 'spawnTeam']);
  });
});
