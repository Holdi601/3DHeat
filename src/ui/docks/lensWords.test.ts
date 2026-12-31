import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { chipWords } from './filterChips';
import { filterWords } from './picture';
import { CANON } from '../../data/canonical';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the lens bar after the RA-3 re-take', () => {
  const d = { teamLabels: ['blue', 'red'], personLabels: [], attrs: [{ name: CANON.vehicleClass, kind: 'category', categories: ['tank', 'armoured'], min: 0, max: 1 }] } as unknown as Dataset;

  it("names bare colour teams in the reader's words in chips and the picture's caption", () => {
    expect(chipWords(d, { kind: 'teams', allowed: [1] })).toContain('Red');
    expect(filterWords(d, { kind: 'teams', allowed: [0, 1] })).toBe('Blue, Red');
    expect(filterWords(d, { kind: 'categories', column: CANON.vehicleClass, allowed: [0] })).toContain('Tank');
    expect(src('../HeatLegend.tsx')).toContain('teamName(dataset, i)');
  });

  it('shows the display tips only on the Display page, never in the bar over the view', () => {
    expect(src('../panels/HeatDisplayBar.tsx')).toContain('<Movable id="bar.heatDisplay" onlyPlaced={docks}>');
    expect(src('../shell/placement.tsx')).toContain('if (!place && onlyPlaced) return null;');
  });
});
