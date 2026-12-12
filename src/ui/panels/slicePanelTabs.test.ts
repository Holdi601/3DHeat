import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The map slice in every tab that draws a level (user test 2026-12-12, H7): the heat tab had it, the match, race
 * and tactics tabs did not. Read from App.tsx's tab branches, each from its condition to the next one's.
 */
describe('the slice panel is in every tab with a level', () => {
  const app = readFileSync(fileURLToPath(new URL('../../App.tsx', import.meta.url)), 'utf8');
  const marks = ['planTab ? (', 'raceTab ? (', 'matchTab ? (', '<TaskBar tab="heat" />'];
  const at = marks.map((m) => app.indexOf(m));

  it('finds every tab branch', () => {
    for (const i of at) expect(i).toBeGreaterThan(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  for (let k = 0; k < marks.length; k++) {
    it(`has a slice in the ${['tactics', 'race', 'match', 'heat'][k]} tab`, () => {
      const end = k + 1 < at.length ? at[k + 1] : app.indexOf('className="stage"');
      expect(app.slice(at[k], end)).toContain('<SlicePanel />');
    });
  }
});
