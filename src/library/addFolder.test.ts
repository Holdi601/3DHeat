/** What becomes of a folder given to the Library is said, in the page's language (2026-12-31, a walk through the real app). */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';

const said = vi.hoisted(() => [] as string[]);
vi.mock('../ui/shell/kit', async (real) => ({ ...(await real<object>()), toast: (text: string) => said.push(text) }));

import { addFolder, ASK } from './addFolder';
import { lib, type Root } from './api';

const root = (over: Partial<Root>): Root => ({ id: 7, path: 'D:/Made up', watch: true, lastScan: 1, scanMs: 1, online: true, reachable: true, files: 0, items: 0, ...over });
const looks = (...each: Array<Partial<Root>>) => {
  const roots = vi.spyOn(lib, 'roots');
  for (const e of each) roots.mockResolvedValueOnce([root(e)]);
  return roots;
};

describe('a folder for the Library', () => {
  beforeEach(() => {
    said.length = 0;
    ASK.ms = 1;
    vi.spyOn(lib, 'addRoot').mockResolvedValue({ id: 7 });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await setLanguage('en');
  });

  it('that is not there: said in words, not in the server\'s', async () => {
    vi.spyOn(lib, 'addRoot').mockRejectedValue(new Error('not a folder (or not reachable now): Z:\\nowhere'));
    expect(await addFolder(' Z:\\nowhere ', true)).toBe(false);
    expect(said).toEqual(['There is no folder Z:\\nowhere on this computer, or it cannot be reached now.']);
    await setLanguage('de');
    await addFolder('Z:\\nowhere', true);
    expect(said[1]).toMatch(/^Den Ordner Z:\\nowhere gibt es/);
  });

  it('with nothing in it that is known: said once the look is over', async () => {
    const roots = looks({ lastScan: null }, { lastScan: 5, files: 3 });
    expect(await addFolder('D:/Made up', false)).toBe(true);
    await vi.waitFor(() => expect(said).toHaveLength(2));
    expect(roots).toHaveBeenCalledTimes(2);
    expect(said[1]).toContain('Is it the right folder?');
  });

  it('that is watched may be empty today', async () => {
    looks({});
    await addFolder('D:/Made up', true);
    await vi.waitFor(() => expect(said).toHaveLength(2));
    expect(said[1]).toContain('by themselves');
  });

  it('with replays in it needs no more words', async () => {
    const roots = looks({ items: 4 });
    await addFolder('D:/Made up', true);
    await vi.waitFor(() => expect(roots).toHaveBeenCalled());
    await new Promise((go) => setTimeout(go, 20));
    expect(said).toEqual(['Folder added: looking at it now']);
  });
});
