import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en/salvo.json';
import { GAME_NOTES, GENERIC_NOTES, gameNote, type NoteSlot } from './gameNotes';

const SLOTS: NoteSlot[] = ['note', 'stock', 'near', 'noEnds', 'hitsUnknown', 'caption', 'explain', 'readingTitle', 'goodMiss', 'luckModel', 'coverFlag', 'coverCause', 'stopped'];
const GAMES = [...Object.keys(GAME_NOTES), 'arma', 'squad', null];

describe("each game's notes", () => {
  it('no game shows a key another listed game owns', () => {
    const owner = new Map<string, Set<string>>();
    for (const [g, notes] of Object.entries(GAME_NOTES)) for (const k of Object.values(notes)) (owner.get(k!) ?? owner.set(k!, new Set()).get(k!)!).add(g);
    for (const g of GAMES) {
      for (const s of SLOTS) {
        const k = gameNote(g, s);
        if (!k) continue;
        const owners = owner.get(k);
        if (owners) expect(owners.has(g ?? ''), `${g} ${s} -> ${k}`).toBe(true);
        else expect(Object.values(GENERIC_NOTES)).toContain(k);
      }
    }
  });

  it("CS2 never shows the War Thunder or World of Warships notes", () => {
    const wt = new Set(Object.values(GAME_NOTES.warthunder));
    const wows = new Set(Object.values(GAME_NOTES.wows));
    for (const s of SLOTS) {
      const k = gameNote('cs2', s);
      expect(k && (wt.has(k) || wows.has(k)) ? k : null, s).toBeNull();
      expect(k === null || k.startsWith('salvo.cs2.') || k.startsWith('salvo.generic.'), `${s} -> ${k}`).toBe(true);
    }
  });

  it('a game not listed gets no note over the list, only plain words', () => {
    expect(gameNote('squad', 'note')).toBeNull();
    expect(gameNote(null, 'stock')).toBeNull();
    expect(gameNote('arma', 'caption')).toBe('salvo.generic.caption');
  });

  it('every key named is in the English texts', () => {
    const keys = new Set(Object.keys(en));
    for (const g of GAMES) for (const s of SLOTS) {
      const k = gameNote(g, s);
      if (k) expect(keys.has(k), k).toBe(true);
    }
  });
});
