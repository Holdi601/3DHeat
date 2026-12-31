import { describe, expect, it } from 'vitest';
import { placesOf } from './placesList';

const tally = (rows: number) => ({ rows, valued: 0, sum: 0, min: Infinity, max: -Infinity });

describe('the World map places list (R3-5)', () => {
  it('keeps only regions with rows, most first, ties by id', () => {
    expect(placesOf(['FR', 'DE', 'AT', 'BE'], [tally(3), tally(0), tally(9), tally(3)])).toEqual([
      { id: 'AT', rows: 9 },
      { id: 'BE', rows: 3 },
      { id: 'FR', rows: 3 },
    ]);
  });
  it('is empty without rows', () => {
    expect(placesOf(['FR'], [tally(0)])).toEqual([]);
  });
});

describe('the empty Places part (DESIGN.md RA-10)', () => {
  it('says what to open and has the button for it, not a page that loads nothing', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./GlobePlaces.tsx', import.meta.url), 'utf8');
    expect(src).toContain('data-testid="globe-places-open"');
    const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en/globeData.json', import.meta.url), 'utf8')) as Record<string, string>;
    expect(en['globe.places.empty']).not.toMatch(/Display/);
  });
});
