import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AnalyseHead } from './Inspector';

describe("Analyse's head row (DESIGN.md R3-14)", () => {
  it('offers Two groups and What stands out, each one click', () => {
    const html = renderToStaticMarkup(<AnalyseHead />);
    expect(html).toContain('data-testid="analyse-head"');
    expect(html).toContain('Two groups');
    expect(html).toContain('What stands out');
    // Two groups needs data: without it, the button says so by being off.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-usage="analyse:groups"/);
    // The map: Map check, also off without data.
    expect(html).toContain('The map');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-usage="analyse:map"/);
  });
});
