import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// DESIGN.md RA-22: the "On the map" switches at the top of the Display page, the keys owned by the row over the view
// alone (two owners would switch twice); Charts only on Analyse.
describe('the On the map row at the top of Display', () => {
  it('stands first on the Match Display page and does not take the keys', () => {
    const src = readFileSync(new URL('./Inspector.tsx', import.meta.url), 'utf8');
    expect(src).toContain("{page === 'display' && tab === 'match' && <DisplayMapRow />}");
    expect(src).toContain('<MapRow d={d} keys={false} />');
    const cap = readFileSync(new URL('./Caption.tsx', import.meta.url), 'utf8');
    expect(cap).toContain('if (!engine || !owner) return;');
  });
  it('has no Charts button on the Display page in the new layout', () => {
    const src = readFileSync(new URL('../replay/DisplayPanel.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/\{!docks && \(\s*<button\s*onClick=\{\(\) => r\(\)\.setChart/);
  });
});
