/** The Library's dates are in the window's language, not always in the browser's. */
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { date } from './games';

const at = new Date(2026, 9, 2, 15, 4).getTime();
afterEach(() => vi.unstubAllGlobals());
afterAll(() => setLanguage('en'));

it('a German window in an English browser writes German dates, and back', async () => {
  vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] });
  await setLanguage('de');
  expect(date(at, false)).toBe('02.10.2026');
  await setLanguage('en');
  expect(date(at, false)).toBe('Oct 2, 2026');
  expect(date(null)).toBe('');
});

it("the browser's own form counts when it speaks the window's language", async () => {
  vi.stubGlobal('navigator', { language: 'de-AT', languages: ['de-AT'] });
  await setLanguage('de');
  expect(date(new Date(2026, 0, 2).getTime(), false)).toBe(new Intl.DateTimeFormat('de-AT', { dateStyle: 'medium' }).format(new Date(2026, 0, 2)));
});
