import { afterEach, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { loadsIn } from './LoadCard';

afterEach(() => setLanguage('en'));

it('a small file loads in a moment, not in "about <1s"', async () => {
  expect(loadsIn(0.2)).toBe('loads in a moment');
  expect(loadsIn(1.4)).toBe('loads in a moment');
  expect(loadsIn(12)).toMatch(/^loads in about 12/);
  await setLanguage('de');
  expect(loadsIn(0.2)).toBe('ist gleich geladen');
});
