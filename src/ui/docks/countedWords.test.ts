import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('what is counted, in words (DESIGN.md R3-13)', () => {
  it('shows every choice with its word from 1600 px, icons only below', () => {
    const css = readFileSync(new URL('./caption.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.counted-word \{\s*display: none;/);
    expect(css).toMatch(/@media \(min-width: 1600px\) \{[\s\S]*?\.counted-word \{\s*display: inline;/);
    expect(css).not.toMatch(/\.counted button \{\s*width: 32px;/);
  });

  it('says the sentence of the choice under the pointer in the place of the one beside the strip', () => {
    const src = readFileSync(new URL('./Caption.tsx', import.meta.url), 'utf8');
    expect(src).toContain('onPointerEnter={() => setOver(c)}');
    expect(src).toContain('<b>{t(`docks.counted.${over}`)}</b>');
  });
});
