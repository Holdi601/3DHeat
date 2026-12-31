import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { heightMetres } from '../panels/VolumePanel';
import { undoTarget } from './railUndo';

// DESIGN.md RA-7: Compare as the mock's centred window; area heights in metres; Undo / Redo on the rail's arrows,
// Save / Load / Remove all behind More.
describe('Compare and the area page in the new layout', () => {
  it('opens Compare as a centred window, not a low sheet', () => {
    const css = readFileSync(new URL('../versus/versus.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.app\.docks \.vs-window \{[^}]*top: 50%;[^}]*transform: translate\(-50%, -50%\);/);
    expect(css).toMatch(/\.app\.docks \.vs-window \{[^}]*height: min\(calc\(100% - 24px\), 700px\);/);
  });
  it('says area heights in metres with one decimal', () => {
    expect(heightMetres(2.02, 1)).toBe(2);
    expect(heightMetres(147.743, 1)).toBe(147.7);
    expect(heightMetres(500, 100)).toBe(5);
    const src = readFileSync(new URL('../panels/VolumePanel.tsx', import.meta.url), 'utf8');
    expect(src).toContain('unit="m" step={0.1} value={heightMetres(floor, upm)}');
  });
  it('lets the rail arrows undo what was changed last, marks or areas', () => {
    expect(undoTarget('areas', 2, 1)).toBe('areas');
    expect(undoTarget('marks', 2, 1)).toBe('marks');
    expect(undoTarget('areas', 2, 0)).toBe('marks');
    expect(undoTarget('marks', 0, 3)).toBe('areas');
    expect(undoTarget('marks', 0, 0)).toBeNull();
  });
  it('keeps Save, Load and Remove all behind More on the area page', () => {
    const src = readFileSync(new URL('../panels/VolumePanel.tsx', import.meta.url), 'utf8');
    const more = src.indexOf('<details className="area-io-more">');
    expect(more).toBeGreaterThan(0);
    expect(src.indexOf("t('volumes.io.save')", more)).toBeGreaterThan(more);
    expect(src).toContain("display: docks ? 'none' : undefined");
  });
});
