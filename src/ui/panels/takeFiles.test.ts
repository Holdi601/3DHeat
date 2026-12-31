/** Every file somebody opens leads somewhere, whatever tab is open (2026-12-31: a demo and a letter both did nothing one could see). */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('window', { setTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }));
const h = vi.hoisted(() => ({ replays: [] as string[], laps: [] as string[], handed: [] as string[] }));
vi.mock('../../open/openReplay', () => ({ openReplays: async (f: File[]) => void h.replays.push(...f.map((x) => x.name)) }));
vi.mock('../race/actions', () => ({ loadLapFiles: async (f: Array<{ file: File }>) => void h.laps.push(...f.map((x) => x.file.name)) }));
vi.mock('../../session/dataRefs', async (real) => ({ ...(await real<object>()), handPicked: (f: Array<{ file: File }>) => void h.handed.push(...f.map((x) => x.file.name)) }));
vi.mock('../shell/sections', async (real) => ({ ...(await real<object>()), sectionMounted: () => true }));

import { setLanguage } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { toastTexts, useToasts } from '../shell/kit';
import { takeFiles } from './OpenData';

const pick = (name: string, text = 'made up') => ({ file: new File([text], name), relativePath: name });

beforeEach(async () => {
  await setLanguage('en');
  Object.assign(h, { replays: [], laps: [], handed: [] });
  useToasts.setState({ list: [] });
  useRaceStore.getState().setTab('heat');
});

describe('opening a file', () => {
  it("a game's own replay is converted", async () => {
    await takeFiles([pick('de_made_up.dem')]);
    expect(h).toEqual({ replays: ['de_made_up.dem'], laps: [], handed: [] });
  });

  it('a lap opens on the Race tab', async () => {
    await takeFiles([pick('monza.session.json')]);
    expect(h.laps).toEqual(['monza.session.json']);
    expect(useRaceStore.getState().tab).toBe('race');
  });

  it('a table goes to the Source panel, and replays beside it are told of', async () => {
    await takeFiles([pick('log.csv'), pick('a.wrpl')]);
    expect(h.handed).toEqual(['log.csv', 'a.wrpl']);
    expect(h.replays).toEqual([]);
    expect(toastTexts().join()).toContain('One replay in there was not opened');
  });

  it('what 3DHeat cannot read is said over the view, in both languages', async () => {
    await takeFiles([pick('letter.docx')]);
    expect(toastTexts().join()).toContain('3DHeat cannot open letter.docx.');
    await setLanguage('de');
    await takeFiles([pick('leer.csv', '')]);
    expect(toastTexts().join()).toContain('leer.csv ist leer.');
  });
});
