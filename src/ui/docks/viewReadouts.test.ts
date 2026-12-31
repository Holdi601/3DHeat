import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// DESIGN.md RA-9: the key strip for the first session only, then behind "?"; the speed read-out only while the camera
// flies, or on the Views page.
describe('read-outs in the view', () => {
  it('shows the key strip in the first session only in the new layout', () => {
    const src = readFileSync(new URL('../ViewHint.tsx', import.meta.url), 'utf8');
    expect(src).toContain("export const FIRST_KEY = 'heat3d.hint.firstSession';");
    expect(src).toContain('if (docks && !firstSession) return null;');
  });
  it('shows the speed read-out only while flying, held or set, and on the Views page', () => {
    const css = readFileSync(new URL('./docks.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(css).toContain('.app.docks .speed-hud:not(.flying, .lit, .active, :hover) {\n  opacity: 0;');
    expect(css).toContain(".app.docks:has(> .sidebar[data-page='views']) .speed-hud {\n  opacity: 1;");
    const src = readFileSync(new URL('../SpeedOverlay.tsx', import.meta.url), 'utf8');
    expect(src).toContain("classList.toggle('flying', now - flewAt.current < FLASH_MS)");
  });
});
