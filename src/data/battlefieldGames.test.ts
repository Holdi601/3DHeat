import { describe, expect, it } from 'vitest';
import { frostbiteGameKey, frostbiteLevelOf, frostbiteLevelsFor, parseFrostbiteGameKey, tableLevelName } from './frostbiteLevel';
import { classify, levelFor, type CatalogItem } from './catalogIndex';
import { folderGameName, mapTitle } from './mapNames';
import { gameName as pickGameName, gameOfKind } from './pickIdentity';
import { canonGame, gameName } from '../library/games';
import { tacticsGameFor } from '../tactics/games';
import battlefield from '../plugins/manifests/battlefield.json';
import type { StoredLevelMeta } from './levelLibrary';

/** Every Battlefield the maps tool writes levels for, beyond 4, 1 and 6: levels folder, Library id, name, a level of it. */
const GAMES: [folder: string, id: string, name: string, level: string][] = [
  ['battlefield-v', 'bfv', 'Battlefield V', 'MP_Arras'],
  ['battlefield-1942', 'bf1942', 'Battlefield 1942', 'Wake'],
  ['battlefield-vietnam', 'bfvietnam', 'Battlefield Vietnam', 'Operation_Hastings'],
  ['battlefield-2', 'bf2', 'Battlefield 2', 'Strike_at_Karkand'],
  ['battlefield-2142', 'bf2142', 'Battlefield 2142', 'Camp_Test'],
  ['battlefield-heroes', 'bfheroes', 'Battlefield Heroes', 'Village_Test'],
  ['battlefield-3', 'bf3', 'Battlefield 3', 'MP_Test'],
  ['battlefield-hardline', 'bfh', 'Battlefield Hardline', 'mp_test'],
  ['battlefield-bad-company-2', 'bc2', 'Battlefield: Bad Company 2', 'MP_004'],
  ['battlefield-2042', 'bf2042', 'Battlefield 2042', 'MP_Test2042'],
];

const meta = (game: string, id: string) => ({ id, name: id, game }) as unknown as StoredLevelMeta;
const item = (path: string): CatalogItem => ({ path, ...classify(path)!, bytes: 1, mtime: 1, sha256: null, extractor: null, gameBuild: null });

describe('every Battlefield game the maps tool writes', () => {
  it.each(GAMES)('reads %s levels off the part names and keeps them', (folder, _id, _name, level) => {
    const id = frostbiteLevelOf(['ground:terrain', `ground:terrain @${folder}/${level}`, `structure:props @${folder}/${level}`]);
    expect(id).toEqual({ game: folder, map: level });
    expect(parseFrostbiteGameKey(frostbiteGameKey(id!))).toEqual(id);
  });

  it.each(GAMES)('names %s as the game does, in the Library, the load card and the level panel', (folder, id, name) => {
    expect(canonGame(folder)).toBe(id);
    expect(canonGame(name)).toBe(id);
    expect(gameName(id)).toBe(name);
    expect(folderGameName(folder)).toBe(name);
    expect(pickGameName(folder)).toBe(name);
    expect(gameOfKind(`${folder}-capture`)).toBe(folder);
    expect(tacticsGameFor(folder)).toBe('battlefield');
    expect(battlefield.games).toContainEqual({ id, name });
  });

  it.each(GAMES)('finds a %s level whatever case and separators a table writes', (folder, _id, _name, level) => {
    const library = [meta(`frostbite:${folder}:${level}`, 'own'), meta('frostbite:battlefield-4:MP_Other', 'other')];
    const spaced = level.replace(/_/g, ' ').toLowerCase();
    const dashed = level.replace(/_/g, '-').toUpperCase();
    for (const asked of [level, level.toLowerCase(), spaced, dashed]) {
      expect(tableLevelName(asked)).toBe(asked);
      expect(frostbiteLevelsFor(library, asked).map((l) => l.id)).toEqual(['own']);
    }
    const items = [item(`${folder}/${level}.glb`), item('battlefield-4/MP_Other.glb')];
    expect(items[0]).toMatchObject({ game: folder, kind: 'level', name: level });
    expect(levelFor(items, spaced)?.path).toBe(`${folder}/${level}.glb`);
    expect(levelFor(items, dashed, folder)?.path).toBe(`${folder}/${level}.glb`);
  });

  it('reads a table map name trimmed, and nothing that is no name', () => {
    expect(tableLevelName('  strike at karkand ')).toBe('strike at karkand');
    expect(tableLevelName('mp_arras')).toBe('mp_arras');
    expect(tableLevelName('12345')).toBeNull();
    expect(tableLevelName('a/b')).toBeNull();
    expect(tableLevelName('')).toBeNull();
    expect(tableLevelName(7)).toBeNull();
  });

  it('keeps one name two games share ambiguous', () => {
    const library = [meta('frostbite:battlefield-2:Strike_at_Karkand', 'a'), meta('frostbite:battlefield-3:Strike_at_Karkand', 'b')];
    expect(frostbiteLevelsFor(library, 'strike at karkand').map((l) => l.id)).toEqual(['a', 'b']);
  });

  it("says Battlefield 3's code names as the maps are called", () => {
    expect(mapTitle('battlefield-3', 'MP_001')).toBe('Grand Bazaar');
    expect(mapTitle('battlefield-3', 'XP1_004')).toBe('Wake Island');
    expect(mapTitle('battlefield-v', 'MP_Arras')).toBe('Arras');
    expect(mapTitle('battlefield-2', 'Strike_at_Karkand')).toBe('Strike At Karkand');
  });

  it("reads other names from one table, nothing from an object's own words (a panel's list asks each render)", () => {
    expect(canonGame('War Thunder')).toBe('warthunder');
    expect(canonGame('dota')).toBe('dota2');
    expect(canonGame('constructor')).toBe('');
    expect(canonGame('toString')).toBe('');
  });
});
