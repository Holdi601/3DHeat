import { describe, expect, it } from 'vitest';
import { filtersLocked } from './FilterPanel';

describe('filters for a viewer in a session (user test 2026-12-12, S6)', () => {
  const s = (role: string | null, on = true, own: string[] = [], state = 'joined') => ({ state, role, sync: { on, own } });
  it('read-only for a viewer who keeps them in sync, free otherwise', () => {
    expect(filtersLocked(s('viewer'))).toBe(true);
    expect(filtersLocked(s('viewer', true, ['filters']))).toBe(false);
    expect(filtersLocked(s('viewer', false))).toBe(false);
    for (const r of ['draw', 'elevated', 'admin', 'host']) expect(filtersLocked(s(r))).toBe(false);
    expect(filtersLocked(s(null, true, [], 'off'))).toBe(false);
  });
});
