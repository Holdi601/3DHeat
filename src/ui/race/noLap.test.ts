/** A table that is no lap, dropped on the Race tab, opens where it can be read (2026-12-31: one small line in the panel). */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('window', { setTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }));
const h = vi.hoisted(() => ({ taken: [] as string[] }));
vi.mock('../panels/OpenData', () => ({ takeFiles: async (f: Array<{ file: File }>) => void h.taken.push(...f.map((x) => x.file.name)) }));

import { useRaceStore } from '../../state/raceStore';
import { toastTexts, useToasts } from '../shell/kit';
import { loadLapFiles } from './actions';

describe('files on the Race tab', () => {
  beforeEach(() => {
    h.taken = [];
    useToasts.setState({ list: [] });
    useRaceStore.setState({ laps: [], error: null });
  });

  it('a table without a lap goes to the Heatmap, and that is said', async () => {
    await loadLapFiles([new File(['Spieler;PosX;PosY\nA;1,5;2,5\n'], 'made-up.csv'), new File(['x'], 'm.3dheat')]);
    expect(h.taken).toEqual(['made-up.csv', 'm.3dheat']);
    expect(toastTexts()).toHaveLength(1);
    expect(useRaceStore.getState().error).toBe(null);
  });

  it('a lap table stays, and a broken lap is said here', async () => {
    await loadLapFiles([new File(['time,x,z\n0,1,2\n0.1,2,3\n0.2,3,4\n'], 'lap.csv')]);
    expect(useRaceStore.getState().laps).toHaveLength(1);
    await loadLapFiles([new File(['{}'], 'lap.json')]);
    expect(useRaceStore.getState().error).toBeTruthy();
    expect(h.taken).toEqual([]);
  });
});
