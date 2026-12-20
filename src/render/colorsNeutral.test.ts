import { describe, expect, it } from 'vitest';
import { isNeutralTeam, teamMemberColor, teamNeutralColor, unitColor } from './colors';

describe('units of no side', () => {
  it("draws a level's own units (no team beside real teams) neutral grey, never a team-looking colour (2026-12)", () => {
    const labels = ['1', '2', ''];
    expect(isNeutralTeam(labels, 2)).toBe(true);
    expect(isNeutralTeam(labels, 0)).toBe(false);
    // One unlabelled group and nothing else is no "neutral": it keeps the palette.
    expect(isNeutralTeam([''], 0)).toBe(false);
    const d = { teamLabels: labels, personTeam: Uint8Array.of(0, 1, 2), personSlot: Uint8Array.of(0, 0, 0), teamSizes: Uint8Array.of(1, 1, 1) };
    const grey = unitColor(d, 2);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(0.02);
    expect(grey.map((v) => v.toFixed(2))).toEqual(teamNeutralColor().map((v) => v.toFixed(2)));
    expect(unitColor(d, 0)).toEqual(teamMemberColor(0, 0, 1));
  });
});
