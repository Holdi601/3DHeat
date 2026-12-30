import { describe, expect, it } from 'vitest';
import { openCommands } from '../shell/openCommands';
import { useShell } from '../shell/shellStore';
import { IN_TOP_BAR, itemLine, OPEN_GROUPS } from './OpenMenu';

describe('the Open menu', () => {
  it('has every way to open something, once', () => {
    useShell.setState({ layout: 'docks' });
    const ids = OPEN_GROUPS.flatMap((g) => g.ids);
    expect(new Set(ids).size).toBe(ids.length);
    // What was open before is in the other column.
    // Watch together only in the top bar (DESIGN.md R3-17).
    expect(ids).not.toContain('together');
    expect([...ids].sort()).toEqual(openCommands(null).filter((c) => !c.recent && !IN_TOP_BAR.includes(c.id)).map((c) => c.id).sort());
  });

  it('says where and when a match was, and the game while the map is not known', () => {
    expect(itemLine({ map: 'Demo valley', mode: 'Conquest', game: 'cs2', started: null })).toBe('Demo valley › Conquest');
    expect(itemLine({ map: null, mode: null, game: 'cs2', started: null })).not.toBe('');
    expect(itemLine({ map: 'Demo valley', mode: null, game: null, started: Date.UTC(2026, 0, 2) })).toMatch(/^Demo valley · /);
  });
});
