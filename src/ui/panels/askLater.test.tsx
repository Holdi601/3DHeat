import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { purposeOffers } from '../../data/purpose';
import { setLanguage } from '../../i18n';
import { askLater, PurposeList } from './PurposeChoice';

afterEach(() => setLanguage('en'));

const one = { matches: 1, matchesOf: null, verdict: 'fits' as const, stride: 1, hits: false };

it('one match that fits is not asked about first', () => {
  expect(askLater(one, 'everything')).toBe(true);
  // While its rows are still counted, so the card does not jump.
  expect(askLater({ ...one, verdict: null }, 'everything')).toBe(true);
});

it('the question stays where the answer matters', () => {
  expect(askLater({ ...one, matches: 12 }, 'everything')).toBe(false);
  expect(askLater({ ...one, matchesOf: 40 }, 'everything')).toBe(false);
  expect(askLater({ ...one, verdict: 'tight' }, 'everything')).toBe(false);
  expect(askLater({ ...one, verdict: 'too-big' }, 'everything')).toBe(false);
  expect(askLater({ ...one, stride: 4 }, 'everything')).toBe(false);
  // A part chosen already must be seen.
  expect(askLater(one, 'kills')).toBe(false);
});

it('one line stands for the choices, in English and German', async () => {
  const offers = purposeOffers({ gameId: 'warthunder', columns: ['x', 'y', 'z', 'event'], names: ['a.3dheat'] });
  const later = () => renderToStaticMarkup(<PurposeList offers={offers} later />);
  expect(later()).toContain('Load only a part of it…');
  expect(later()).not.toContain('radiogroup');
  expect(renderToStaticMarkup(<PurposeList offers={offers} />)).toContain('What do you want to see?');
  await setLanguage('de');
  expect(later()).toContain('Nur einen Teil davon laden…');
});
