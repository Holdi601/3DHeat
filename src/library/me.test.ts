/**
 * "This is me" between the viewer and the Library's catalogue (me.ts), and the maps' names for showing (plain.ts).
 * Every name here is made up.
 */
import { describe, expect, it } from 'vitest';
import { change, meet } from './me';
import { plainMap, readable, setMapNames } from './plain';
import { shownTitle, secondWords } from './look';

describe('"This is me", kept once', () => {
  it('fills each side with what only the other has; the viewer wins where both name someone', () => {
    expect(meet({ cs2: 'Ann' }, { dota2: 'Ann2' })).toEqual({ toLocal: { dota2: 'Ann2' }, toServer: { cs2: 'Ann' } });
    expect(meet({ cs2: 'Ann' }, { cs2: 'Old' })).toEqual({ toLocal: {}, toServer: { cs2: 'Ann' } });
    expect(meet({ cs2: 'Ann' }, { cs2: 'Ann' })).toEqual({ toLocal: {}, toServer: {} });
    // A name under no game (data that names none) stays in the viewer.
    expect(meet({ '': 'Ann' }, {})).toEqual({ toLocal: {}, toServer: {} });
  });
  it('tells the catalogue what changed, a forgotten name as empty', () => {
    expect(change({ cs2: 'Ann' }, { cs2: 'Ann', dota2: 'Bea' })).toEqual({ dota2: 'Bea' });
    expect(change({ cs2: 'Ann' }, {})).toEqual({ cs2: '' });
    expect(change({ cs2: 'Ann' }, { cs2: 'Bea' })).toEqual({ cs2: 'Bea' });
    expect(change({ cs2: 'Ann' }, { cs2: 'Ann' })).toEqual({});
  });
});

describe("a map in a player's words", () => {
  const words = { game: (g: string | null) => String(g), kind: (k: string) => k };
  const it0 = { kind: 'match' as const, game: 'warthunder', name: 'x.3dheat', title: null, teams: null, map: 'avg_green_field', mode: 'Domination', type: 'Realistic-Ground', named: false };

  it("is the game's short word made readable where nothing better is known", () => {
    setMapNames([]);
    expect(readable('warthunder', 'avg_green_field')).toBe('Green Field');
    expect(readable('warthunder', 'air_far_hills')).toBe('Far Hills');
    expect(readable('cs2', 'de_alpha')).toBe('Alpha');
    expect(readable('dcs', 'forest_valley')).toBe('Forest Valley');
    // A name already written for people, and another game's word that only looks like a prefix, stay.
    expect(readable('dcs', 'Caucasus')).toBe('Caucasus');
    expect(readable('dcs', 'de_alpha')).toBe('De Alpha');
    expect(readable(null, 'de_alpha')).toBe('de_alpha');
    expect(plainMap('warthunder', null)).toBeNull();
    expect(shownTitle(it0, words)).toBe('Green Field, Domination');
    expect(secondWords(it0, 'Green Field, Domination')).toEqual(['Realistic-Ground']);
  });

  it('is the name most of its files carry, the same on a card and in a filter', () => {
    expect(
      setMapNames([
        { game: 'warthunder', map: 'avg_green_field', name: 'Old Field' },
        { game: 'warthunder', map: 'avg_green_field', name: 'North Meadow' },
      ]),
    ).toBe(true);
    expect(plainMap('warthunder', 'avg_green_field')).toBe('North Meadow');
    // A filter over several games does not say the game.
    expect(plainMap(null, 'avg_green_field')).toBe('North Meadow');
    expect(plainMap(null, 'avg_other')).toBe('avg_other');
    expect(plainMap('cs2', 'avg_green_field')).toBe('Avg Green Field');
    expect(shownTitle(it0, words)).toBe('North Meadow, Domination');
    // The same list again changes nothing (nothing is drawn again).
    expect(
      setMapNames([
        { game: 'warthunder', map: 'avg_green_field', name: 'Old Field' },
        { game: 'warthunder', map: 'avg_green_field', name: 'North Meadow' },
      ]),
    ).toBe(false);
    setMapNames([]);
  });
});
