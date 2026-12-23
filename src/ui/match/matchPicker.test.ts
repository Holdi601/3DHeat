import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en/match.json';
import de from '../../i18n/locales/de/match.json';
import { areRounds, withoutCount } from './MatchPicker';
import enData from '../../i18n/locales/en/data.json';
import deData from '../../i18n/locales/de/data.json';

describe('the list of matches in the replay', () => {
  it('calls the rounds of one match rounds', () => {
    expect(areRounds(['Round 01', 'Round 02', 'Round 06'])).toBe(true);
    expect(areRounds(['m1 #01', 'm1 #02'])).toBe(true);
    expect(areRounds(['Berlin · Domination', 'Round 02'])).toBe(false);
    expect(areRounds(['Round 01'])).toBe(false);
    expect((en as Record<string, string>)['match.picker.titleRounds']).toBe('Rounds in the replay');
    expect((de as Record<string, string>)['match.picker.titleRounds']).toBe('Runden im Replay');
  });

  it('counts moments, the word of the rest of the program, not rows', () => {
    expect((de as Record<string, string>)['match.picker.rows']).toContain('Momente');
    expect((en as Record<string, string>)['match.picker.rows']).toContain('moments');
    // The data's name says how much it holds (data/msg.ts): in moments too, so a match is not "3,850 rows" in the list.
    expect((enData as Record<string, string>)['data.builder.rows']).toContain('moments');
    expect((deData as Record<string, string>)['data.builder.rows']).toContain('Momente');
  });
});

describe('a match named by its data', () => {
  it('says its count once: the name leaves out what the line under it says', () => {
    expect(withoutCount('heroes.parquet · 3,850 moments', 3850)).toBe('heroes.parquet');
    expect(withoutCount('Round 01', 1053)).toBe('Round 01');
  });
});
