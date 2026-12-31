import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Step } from '../../commands/runner';
import { setLanguage } from '../../i18n';
import { countText, lineText, shownKeys, stepText } from './stepText';

const step = (key: string, values: Record<string, string | number>) => ({ done: { key, values } }) as unknown as Step;

describe("a step in the reader's words", () => {
  beforeAll(() => setLanguage('de'));
  afterAll(() => setLanguage('en'));
  it('names sides as a reader does, a bare number only where it counts sides', () => {
    expect(lineText('red', 'team')).toBe('Rot');
    expect(lineText('2', 'team')).toBe('Seite 2');
    expect(lineText('2', 'round')).toBe('2');
    expect(stepText(step('compare', { sides: 'red / blue' }))).toBe('Rot / Blau verglichen');
    expect(stepText(step('filter', { column: 'team', values: 'red' }))).toContain('Rot');
  });
  it('says what is not written down, a weapon as no weapon', () => {
    expect(lineText('without Weapon')).toBe('ohne Waffe');
    expect(lineText('without vehicle')).toBe('nicht aufgezeichnet');
    expect(lineText('total')).not.toBe('total');
  });
  it('leaves out columns that say nothing, never one the answer cites', () => {
    const line = (label: string, kills: number, deaths: number, players = 16) => ({ label, rows: 2 * kills, players, kills, deaths, kd: kills / deaths });
    const same = [line('total', 100, 100), line('bow', 60, 60), line('sling', 40, 40)];
    expect(shownKeys(same, 'Weapon')).toEqual(['label', 'rows', 'kills']);
    expect(shownKeys(same, 'Weapon', ['players', 'kd'])).toEqual(['label', 'rows', 'players', 'kills', 'kd']);
    expect(shownKeys(same, 'team')).toContain('deaths');
    expect(shownKeys([line('total', 100, 100), line('mage', 60, 50, 8), line('guard', 40, 50, 9)], 'Hero')).toEqual(['label', 'rows', 'players', 'kills', 'deaths', 'kd']);
  });
  it("writes figures the language's way", () => {
    expect(countText('rows', 40800)).toBe('40.800');
    expect(countText('kd', 1.25)).toBe('1,25');
  });
});
