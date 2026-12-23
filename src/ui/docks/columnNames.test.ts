import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en/heat.json';
import de from '../../i18n/locales/de/heat.json';
import { CANON } from '../../data/canonical';
import type { Dataset } from '../../state/types';
import { columnLabel, KNOWN_COLUMNS } from '../panels/FilterPanel';
import { offered, sameAsEventType } from './filterChips';

const words = { en: en as Record<string, string>, de: de as Record<string, string> };

describe('the names of columns many games share', () => {
  it('have a word of their own in English and German, never the file\'s raw name', () => {
    for (const key of new Set(Object.values(KNOWN_COLUMNS))) {
      for (const [lang, w] of Object.entries(words)) expect(w[`heat.filterPanel.col.${key}`], `${lang} ${key}`).toBeTruthy();
    }
    for (const raw of ['weapon', 'side', 'team', 'other', 'Weapon_Name', 'duck_amount', 'event']) expect(columnLabel(raw)).not.toBe(raw);
    expect(columnLabel('weapon')).toBe('Weapon');
    expect(columnLabel('event')).toBe('Event as recorded');
  });

  it('a game\'s own column keeps its name', () => {
    expect(columnLabel('ult_charge')).toBe('ult_charge');
  });
});

describe('the event column of the file beside "Event type"', () => {
  const ds = (raw: string[]): Dataset =>
    ({
      count: 2,
      attrs: [
        { name: 'event', kind: 'category', categories: raw, data: new Uint32Array([0, 1]) },
        { name: CANON.event, kind: 'category', categories: ['kill', 'death'], data: new Uint32Array([0, 1]) },
      ],
    }) as unknown as Dataset;

  it('is left out where each of its words is one of the types: it would say the same twice', () => {
    expect(sameAsEventType(ds(['kill', 'death']), 'event')).toBe(true);
    expect(offered(ds(['kill', 'death']))).toEqual([CANON.event]);
  });

  it('stays, as "Event as recorded", where it holds more (an ability the types call other)', () => {
    expect(sameAsEventType(ds(['kill', 'ult_used']), 'event')).toBe(false);
    expect(offered(ds(['kill', 'ult_used']))).toContain('event');
  });
});
