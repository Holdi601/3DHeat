import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en/influence.json';
import { influenceGame, NOT_IN_RECORDING, notInRecording } from './notInRecording';

const ds = (game: string, attrs: string[] = []) => ({ axes: { game }, attrs: attrs.map((name) => ({ name })) }) as never;

describe('what a game does not record', () => {
  it('finds the game by its id and its other names', () => {
    expect(influenceGame(ds('wows'))).toBe('wows');
    expect(influenceGame(ds('World of Warships'))).toBe('wows');
    expect(influenceGame(ds('War Thunder'))).toBe('warthunder');
    expect(influenceGame(ds('r6siege'))).toBe('r6');
    expect(influenceGame(ds('Arma Reforger'))).toBe('arma-reforger');
    expect(influenceGame(ds('some-game'))).toBeNull();
    expect(notInRecording(ds('some-game'))).toEqual([]);
  });

  it("says each game's own list, never another's", () => {
    expect(notInRecording(ds('wows'))).toContain('influence.missing.instructions');
    expect(notInRecording(ds('cs2'))).not.toContain('influence.missing.instructions');
    expect(notInRecording(ds('warthunder'))).not.toContain('influence.missing.triggered');
    expect(notInRecording(ds('dota'))).not.toContain('influence.missing.recoilSway');
  });

  it('has words for every topic it names', () => {
    const words = en as Record<string, string>;
    for (const keys of Object.values(NOT_IN_RECORDING)) for (const k of keys) expect(words[`influence.missing.${k}`], k).toBeTruthy();
  });
});
