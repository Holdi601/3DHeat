/** The start asks where the maps are only when it found some, and never over the games question (2026-12-31: a new user, who has none, got both at once, at every start). */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { askAtStart, choose, gamesQuestionFirst, useLevels, type FoundFolder, type LevelsStatus } from './LevelsFolder';

const folder = (path: string, maps: number, why: string[], exists = true): FoundFolder => ({ path, exists, maps, games: 0, modelPacks: 0, why });
const status = (current: FoundFolder, others: FoundFolder[], over: Partial<LevelsStatus> = {}): LevelsStatus => ({ current, source: 'default', chosen: false, canChoose: true, candidates: [current, ...others], ...over });

describe('another maps folder', () => {
  const full = folder('D:/levels', 12, ['current']);
  const none = folder('D:/holiday', 0, ['current']);
  let now = full;
  const app = (choice: (path: string) => FoundFolder) => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload, search: '' });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (_cmd: string, a: { path: string }) => status((now = choice(a.path)), []) });
    useLevels.setState({ status: status(now, []), dialog: null, lost: null, error: '' });
    return reload;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    now = full;
  });

  // The wrong folder: it was used at once, and every map was gone without a word (2026-12-31).
  it('without a map, chosen over one with maps, is asked about, and leads back', async () => {
    const reload = app((p) => (p === full.path ? full : none));
    await choose(none.path);
    expect(reload).not.toHaveBeenCalled();
    expect(useLevels.getState().lost).toEqual(full);
    expect(useLevels.getState().dialog).toBe('change');
    await choose(useLevels.getState().lost!.path);
    expect(now).toBe(full);
    expect(useLevels.getState().lost).toBe(null);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is used at once where it has maps, or there were none before', async () => {
    let reload = app(() => folder('E:/more', 3, ['current']));
    await choose('E:/more');
    expect(reload).toHaveBeenCalledTimes(1);
    now = none;
    reload = app(() => folder('E:/other', 0, ['current']));
    await choose('E:/other');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not start the page again over loaded laps or a session', async () => {
    const reload = app(() => folder('E:/more', 3, ['current']));
    useRaceStore.setState({ laps: [{} as never] });
    await choose('E:/more');
    useRaceStore.setState({ laps: [] });
    useSessionStore.setState({ state: 'joined' });
    await choose('E:/more');
    useSessionStore.setState({ state: 'off' });
    expect(reload).not.toHaveBeenCalled();
    // The line that says a restart takes the unit models over too.
    expect(useLevels.getState().restart).toBe(true);
  });

  it('that is not there is said in words', async () => {
    app(() => {
      throw 'not a folder';
    });
    expect(await choose('Z:/x')).toBe(false);
    expect(useLevels.getState().error).toContain('not there');
  });
});

describe('the maps question at the start', () => {
  const empty = folder('C:/data/levels', 0, ['current', 'default'], false);

  it('is not asked of someone without maps', () => {
    expect(askAtStart(status(empty, []))).toBe(false);
    expect(askAtStart(status(empty, [folder('D:/levels', 0, ['found'])]))).toBe(false);
  });

  it('is asked where another folder has them, unless one was chosen or cannot be', () => {
    const found = [folder('D:/levels', 40, ['found'])];
    expect(askAtStart(status(empty, found))).toBe(true);
    expect(askAtStart(status(empty, found, { chosen: true }))).toBe(false);
    expect(askAtStart(status(empty, found, { canChoose: false }))).toBe(false);
    expect(askAtStart(status(folder('C:/data/levels', 40, ['current']), found))).toBe(false);
  });

  it('waits for the games question', () => {
    const state = (welcomed: boolean) => ({ settings: { welcomed }, plugins: [] }) as never;
    expect(gamesQuestionFirst({ looked: false, welcome: false, state: null })).toBe(true);
    expect(gamesQuestionFirst({ looked: true, welcome: true, state: state(false) })).toBe(true);
    // Between the manager's answer and the window: due already.
    expect(gamesQuestionFirst({ looked: true, welcome: false, state: state(false) })).toBe(true);
    expect(gamesQuestionFirst({ looked: true, welcome: false, state: state(true) })).toBe(false);
    // No manager at all (a browser): nothing to wait for.
    expect(gamesQuestionFirst({ looked: true, welcome: false, state: null })).toBe(false);
  });
});
