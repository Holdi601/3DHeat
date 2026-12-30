import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe("a part's value on its header (DESIGN.md R3-4)", () => {
  it('gives way before the title and is dropped under 60 px', () => {
    const css = readFileSync(new URL('./docks.css', import.meta.url), 'utf8');
    expect(css).toMatch(/header:has\(> \.sec-value\) \{\s*flex-wrap: wrap;[\s\S]*?max-height: calc\(1lh \+ 20px\);\s*overflow: hidden;/);
    expect(css).toMatch(/\.sec-value \{\s*flex: 1 1 0;\s*min-width: 60px;/);
  });
});
