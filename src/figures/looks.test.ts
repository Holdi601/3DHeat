import { afterEach, describe, expect, it } from 'vitest';
import { levelClimates, levelEnv, pickLook, sceneLookContext, setLookMode, setPackLevelClimates, setSceneLevel } from './looks';

const looks = [
  { team: 'RU', env: 'winter' },
  { env: 'desert' },
  { nation: 'germany' },
];

afterEach(() => {
  setLookMode('auto');
  setPackLevelClimates([]);
  setSceneLevel(undefined);
});

describe('model looks', () => {
  it('picks by team or faction, then climate, then nation, else the default', () => {
    expect(pickLook(looks, { teams: ['ru'] })).toBe(1);
    expect(pickLook(looks, { teams: ['US'], env: 'desert' })).toBe(2);
    expect(pickLook(looks, { env: 'Desert', nation: 'germany' })).toBe(2);
    expect(pickLook(looks, { nation: 'Germany' })).toBe(3);
    expect(pickLook(looks, { teams: ['US'] })).toBe(0);
    expect(pickLook(undefined, { teams: ['RU'] })).toBe(0);
    // The default's own team wins over a climate look.
    expect(pickLook(looks, { teams: ['US'], env: 'desert' }, { team: 'us' })).toBe(0);
    setLookMode('default');
    expect(pickLook(looks, { teams: ['RU'] })).toBe(0);
  });

  it('reads a level climate from what it says or from its name', () => {
    expect(levelEnv('arcade_norway_snow')).toBe('winter');
    expect(levelEnv('Landscape_Stalingrad_w')).toBe('winter');
    expect(levelEnv('avg_egypt_sinai')).toBe('desert');
    expect(levelEnv('SyriaCity')).toBe('desert');
    expect(levelEnv('de_dust2')).toBeUndefined();
    expect(levelEnv('anything', 'Jungle')).toBe('jungle');
    expect(levelEnv('MP_Desert')).toBe('desert');
    expect(levelEnv('MP_Suez')).toBe('desert');
    expect(levelEnv('MP_FaoFortress')).toBe('desert');
    expect(levelEnv('MP_Amiens')).toBeUndefined();
  });

  it("takes a pack's level climates in their order, as War Thunder picks a camouflage", () => {
    // A Leopard 2A6 and a Pz.IV H as the War Thunder pack has them.
    const leo = [{ env: 'winter' }, { env: 'desert' }, { env: 'urban' }];
    const pz4 = [{ env: 'winter' }, { env: 'desert' }, { env: 'forest' }];
    setPackLevelClimates([{ avg_town: ['forest', 'urban', 'default'], avg_snow: ['winter', 'default'], arcade_alps: ['sand'], avg_green: ['default', 'forest'] }]);
    expect(levelClimates('avg_town')).toEqual(['forest', 'urban', 'default']);
    expect(levelClimates('levels/AVG_Town.glb')).toEqual(['forest', 'urban', 'default']);
    expect(pickLook(leo, { env: levelClimates('avg_town') })).toBe(3);
    expect(pickLook(pz4, { env: levelClimates('avg_town') })).toBe(3);
    expect(pickLook(leo, { env: levelClimates('avg_snow') })).toBe(1);
    // Sand alone matches no camouflage; `default` first keeps the default.
    expect(pickLook(leo, { env: levelClimates('arcade_alps') })).toBe(0);
    expect(pickLook(pz4, { env: levelClimates('avg_green') })).toBe(0);
    // What the level's file says comes first; a level no pack knows is read from its name.
    expect(levelClimates('avg_town', 'desert')).toBe('desert');
    expect(levelClimates('avg_town', ['winter'])).toEqual(['winter']);
    expect(levelClimates('arcade_norway_snow')).toBe('winter');
    // The scene's context follows the packs arriving after the level.
    setPackLevelClimates([]);
    setSceneLevel('avg_green');
    expect(sceneLookContext()).toEqual({});
    setPackLevelClimates([{ avg_green: ['urban'] }]);
    expect(sceneLookContext()).toEqual({ env: ['urban'] });
    expect(sceneLookContext()).toBe(sceneLookContext());
  });

  it('keeps a permanent camouflage (the default) unless something picks the standard paint', () => {
    // World of Warships: the permanent camouflage is the default, `base` keys nothing.
    expect(pickLook([{}], { teams: ['0'], env: 'winter', nation: 'usa' }, { })).toBe(0);
    // Battlefield 4's Z-11W: RU by default, CN a look; Battlefield 6's F-14: NATO by default, PAX a look.
    expect(pickLook([{ team: 'CN', faction: 'CN' }], { teams: ['CN'] }, { team: 'RU', faction: 'RU' })).toBe(1);
    expect(pickLook([{ team: 'CN', faction: 'CN' }], { teams: ['US'] }, { team: 'RU', faction: 'RU' })).toBe(0);
    expect(pickLook([{ team: 'PAX', faction: 'PAX' }], { teams: ['pax'] }, { team: 'NATO', faction: 'NATO' })).toBe(1);
    expect(pickLook([{ team: 'PAX', faction: 'PAX' }], { teams: ['own'] }, { team: 'NATO', faction: 'NATO' })).toBe(0);
  });
});
