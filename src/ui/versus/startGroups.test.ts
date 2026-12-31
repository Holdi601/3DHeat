import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { startGroups } from './VersusPanel';

/** The compare window left open while another match is opened: it kept the last match's teams, and its numbers. Made up. */
const match = (...teamLabels: string[]) => ({ teamId: new Uint8Array(2), teamLabels, attrs: [] }) as unknown as Dataset;

describe('the compare window on another match', () => {
  const first = startGroups({ groups: [], touched: false }, match('Reds', 'Blues'))!;
  it('starts with its teams', () => {
    expect(first.map((g) => g.filter)).toEqual(['team == "Reds"', 'team == "Blues"']);
    expect(startGroups({ groups: first, touched: false }, match('Greens', 'Whites'))?.map((g) => g.label)).toEqual(['Greens', 'Whites']);
  });
  it('leaves the same teams, and the groups the user made', () => {
    expect(startGroups({ groups: first, touched: false }, match('Reds', 'Blues'))).toBeNull();
    expect(startGroups({ groups: first, touched: true }, match('Greens', 'Whites'))).toBeNull();
  });
  it('counts again for another dataset, also where the setup reads the same', () => {
    expect(readFileSync(new URL('./VersusPanel.tsx', import.meta.url), 'utf8')).toMatch(/\}, \[dataset, key\]\);/);
  });
});
