import { describe, expect, it } from 'vitest';
import { packPlaces } from './packPlaces';

const levels = [
  { game: 'cs2', path: 'L/cs2' },
  { game: 'readyornot', path: 'L/readyornot' },
];

describe('the model packs the browser version hands out', () => {
  it('takes a game the list does not name from the levels folder', () => {
    // A list written before Ready or Not had models left its people without them.
    expect(packPlaces({ cs2: 'mine/model-pack.json' }, levels)).toEqual(['mine/model-pack.json', 'L/readyornot']);
    expect(packPlaces({ CS2: 'mine' }, levels)).toEqual(['mine', 'L/readyornot']);
  });
  it('leaves a game out whose path is empty', () => {
    expect(packPlaces({ readyornot: '' }, levels)).toEqual(['L/cs2']);
  });
  it('takes a path or a list as it is given', () => {
    expect(packPlaces('one', levels)).toEqual(['one']);
    expect(packPlaces(['one', 'two', 3], levels)).toEqual(['one', 'two']);
  });
  it('takes the whole levels folder where nothing is given', () => {
    for (const none of [undefined, null, '', [], {}]) expect(packPlaces(none, levels)).toEqual(['L/cs2', 'L/readyornot']);
  });
});
