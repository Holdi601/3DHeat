/** The start asks where the maps are only when it found some, and never over the games question (2026-12-31: a new user, who has none, got both at once, at every start). */

import { describe, expect, it } from 'vitest';
import { askAtStart, gamesQuestionFirst, type FoundFolder, type LevelsStatus } from './LevelsFolder';

const folder = (path: string, maps: number, why: string[], exists = true): FoundFolder => ({ path, exists, maps, games: 0, modelPacks: 0, why });
const status = (current: FoundFolder, others: FoundFolder[], over: Partial<LevelsStatus> = {}): LevelsStatus => ({ current, source: 'default', chosen: false, canChoose: true, candidates: [current, ...others], ...over });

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
