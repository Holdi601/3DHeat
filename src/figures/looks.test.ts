import { afterEach, describe, expect, it } from 'vitest';
import { levelEnv, pickLook, setLookMode } from './looks';

const looks = [
  { team: 'RU', env: 'winter' },
  { env: 'desert' },
  { nation: 'germany' },
];

afterEach(() => setLookMode('auto'));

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
  });
});
