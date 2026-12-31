import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cutAtRest, cutMoreShown, type CutUse } from './cutRest';

const idle: CutUse = {
  on: false,
  outside: false,
  follow: false,
  dragging: false,
  held: false,
  exact: false,
  boxing: false,
  side: false,
  box: false,
};

describe('cut bar at rest', () => {
  it('rests only when nothing about the cut is in use', () => {
    expect(cutAtRest(idle)).toBe(true);
    for (const k of Object.keys(idle) as (keyof CutUse)[]) expect(cutAtRest({ ...idle, [k]: true })).toBe(false);
  });

  it('at rest lets the view show through and keeps its layout, so nothing moves when it opens', () => {
    const css = readFileSync(new URL('./cut.css', import.meta.url), 'utf8');
    const rest = css.slice(css.indexOf('.cut-bar.rest:not(:hover, :focus-within) {'));
    expect(rest).toMatch(/background: transparent;[\s\S]*pointer-events: none;/);
    expect(rest).toMatch(/visibility: hidden;/);
    expect(css).not.toMatch(/\.cut-bar\.rest[^{]*\{[^}]*display: none/);
    // Without floors only the small "Cut" word shows at rest (DESIGN.md R3-1).
    expect(css).toMatch(/\.cut-bar\.rest\.flat:not\(:hover, :focus-within\) > \.cut-head \{\s*visibility: visible;/);
  });
});

describe('the cut ruler in words (DESIGN.md R3-6)', () => {
  it('names its steps from 1600 px, letters below, and everything right of the steps moves with their width', () => {
    const css = readFileSync(new URL('./cut.css', import.meta.url), 'utf8');
    expect(css).toMatch(/@media \(min-width: 1600px\) \{\s*\.cut-bar:has\(\.cut-storey\) \{\s*--st-w: \d+px;/);
    expect(css).not.toMatch(/left: (28|46|49)px;/);
    const bar = readFileSync(new URL('./CutBar.tsx', import.meta.url), 'utf8');
    expect(bar).toContain('<span className="short">{s.short}</span>');
    expect(bar).toContain('<span className="long">{name}</span>');
  });
});

describe('the More row of the cut bar (DESIGN.md R3-1)', () => {
  it('holds Side, Box and the walls until opened, and never hides one that is in use', () => {
    const shut = { open: false, side: false, box: false, walls: false };
    expect(cutMoreShown(shut)).toBe(false);
    for (const k of Object.keys(shut) as (keyof typeof shut)[]) expect(cutMoreShown({ ...shut, [k]: true })).toBe(true);
  });
  it('is one button in the bar, and Side, Box and the walls stand only behind it', () => {
    const src = readFileSync(new URL('./CutBar.tsx', import.meta.url), 'utf8');
    expect(src).toContain('data-testid="cut-more"');
    expect(src).toMatch(/\{!eye && more && \(\s*<div className="cut-row">\s*<button[^>]*cut-side/);
    expect(src).toContain('{(eye || more) && <WallsButton />}');
  });
});

describe('the small Cut button (DESIGN.md RA-4)', () => {
  it('is an icon over its word in a frame, at one place on a map without floors, open or not', () => {
    const css = readFileSync(new URL('./cut.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cut-bar\.flat \{\s*top: var\(--cut-flat-top, 168px\);\s*transform: none;/);
    expect(css).toMatch(/\.cut-bar\.rest\.flat:not\(:hover, :focus-within\) > \.cut-head > span \{[^}]*flex-direction: column;[^}]*box-shadow: inset 0 0 0 1px/);
    expect(css).toMatch(/\.cut-bar\.rest\.flat:not\(:hover, :focus-within\) \.cut-head \.cut-icon \{\s*display: block;/);
    const src = readFileSync(new URL('./CutBar.tsx', import.meta.url), 'utf8');
    expect(src).toContain('<Icon name="layers" size={15} className="cut-icon" />');
  });
});
