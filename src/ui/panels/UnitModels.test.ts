import { describe, expect, it } from 'vitest';
import { unitModelsStatus } from './UnitModels';

const base = { games: ['warthunder', 'dcs'], game: 'dcs', value: '', role: null, needs: [], status: {}, progress: null, models: { loading: 0, failed: 0 } };

describe('unit models line', () => {
  it("says how many of the game models are another game's, never passing them off as the game's own", () => {
    const own = unitModelsStatus({ ...base, use: { units: 10, models: 6, borrowed: 0 } } as never);
    expect(own?.text).toBe('Game models for 6 of 10 units.');
    const lent = unitModelsStatus({ ...base, use: { units: 10, models: 6, borrowed: 2 } } as never);
    expect(lent?.text).toBe('Game models for 6 of 10 units. 2 of them are the same vehicle from another game.');
    expect(lent?.tone).toBe('ok');
    // Another game's models chosen on purpose: all of them are that game's, nothing to point out.
    expect(unitModelsStatus({ ...base, value: 'warthunder', use: { units: 10, models: 6, borrowed: 6 } } as never)?.text).toBe('Game models for 6 of 10 units.');
  });
});
