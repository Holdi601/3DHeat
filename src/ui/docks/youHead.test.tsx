import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { YouFilterQuestions, YouHead } from './YouHead';

describe('"You" at the top of the Match list (R3-2)', () => {
  it('shows nothing while the data does not know who you are', () => {
    expect(renderToStaticMarkup(<YouHead />)).toBe('');
  });
  it('sits on the Match list page head, the one place for your own', () => {
    const src = readFileSync(join(__dirname, 'Inspector.tsx'), 'utf8');
    expect(src).toContain("{page === 'list' && tab === 'match' && <YouHead />}");
  });
  it('asks the same questions first on Filter, on Heatmap and Match, while no filter is on', () => {
    expect(renderToStaticMarkup(<YouFilterQuestions />)).toBe('');
    const src = readFileSync(join(__dirname, 'Inspector.tsx'), 'utf8');
    expect(src).toContain("{page === 'filter' && (tab === 'heat' || tab === 'match') && <YouFilterQuestions />}");
  });
});
