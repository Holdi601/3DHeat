import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '' }));

import type { Coach, CoachCorner } from '../../race/coach';
import { CornerRow } from './CoachSection';

const corner = (over: Partial<CoachCorner>): CoachCorner => ({
  corner: 1, start: [0, 0, 0], middle: [1, 0, 1], end: [2, 0, 2], seconds: 5.4, best: 5, driver: 0.3, line: 0.1, unproven: 0, unsure: 0, certainty: 'medium', next: null, ...over,
} as CoachCorner);
const coach = { driver: 'Ann', seconds: 21, best: 20, paper: 20, laps: [], missing: [], corners: [], order: [] } as unknown as Coach;
const html = (k: CoachCorner, open = true) => renderToStaticMarkup(<CornerRow coach={coach} k={k} rank={1} top={1} open={open} onOpen={() => {}} />);

describe('a corner of the simulated best lap', () => {
  it('splits its time into driving and line once opened', () => {
    expect(html(corner({}), false)).not.toContain('Driving a better line');
    expect(html(corner({}))).toContain('Driving the same line closer to the limit: 0.30 s');
    expect(html(corner({}))).toContain('Driving a better line: 0.10 s');
  });

  it('never shows a time to gain below zero', () => {
    const h = html(corner({ driver: -0.2, line: 0.6 }));
    expect(h).toContain('In Ann&#x27;s lap this line was driven 0.20 s faster than the simulated driver does it');
    expect(h).not.toMatch(/[-−]\d/);
    expect(html(corner({ driver: 0.5, line: -0.1 }))).toContain('costs 0.10 s here and wins it back elsewhere');
    expect(html(corner({ driver: 0.4, line: 0.001 }))).not.toContain('better line');
  });
});
