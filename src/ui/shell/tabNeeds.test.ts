import { describe, expect, it } from 'vitest';
import { tabNeeds } from './tabNeeds';

describe('a workspace with nothing to show yet (DESIGN.md R3-3)', () => {
  it('says what to open: data for Heatmap and Match, a lap for Race', () => {
    const none = { data: false, laps: false };
    expect(tabNeeds('heat', none)).toBe('docks.tabNeeds.heat');
    expect(tabNeeds('match', none)).toBe('docks.tabNeeds.match');
    expect(tabNeeds('race', none)).toBe('docks.tabNeeds.race');
  });

  it('is never dim with what it needs, nor where it has its own start', () => {
    expect(tabNeeds('heat', { data: true, laps: false })).toBeNull();
    expect(tabNeeds('race', { data: false, laps: true })).toBeNull();
    for (const w of ['plan', 'vehicle', 'globe'] as const) expect(tabNeeds(w, { data: false, laps: false })).toBeNull();
  });
});
