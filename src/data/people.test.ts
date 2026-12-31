import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { CANON } from './canonical';
import { aboutPeople } from './people';

const ds = (...attrs: [string, string[]][]) => ({ attrs: attrs.map(([name, categories]) => ({ name, kind: 'category', categories, data: new Uint32Array(0), min: 0, max: 1 })) }) as unknown as Dataset;

describe('whether what falls is a person', () => {
  it('goes by heroes and infantry, and a named vehicle is one', () => {
    expect(aboutPeople(ds(['hero', ['Elk', 'Fox']]))).toBe(true);
    expect(aboutPeople(ds([CANON.vehicleClass, ['infantry', 'other']]))).toBe(true);
    expect(aboutPeople(ds([CANON.vehicleClass, ['infantry', 'tank']]))).toBe(false);
    expect(aboutPeople(ds(['hero', ['Elk', 'Fox']], ['vehicle', ['lorry', 'boat']]))).toBe(false);
    expect(aboutPeople(ds(['weapon', ['axe', 'bow']]))).toBe(false);
  });
  it('with soldiers and vehicles in one battle, goes by what fell most', () => {
    const battle = (fell: number[]) => {
      const c = (name: string, categories: string[], data: number[]) => ({ name, kind: 'category', categories, data: Uint32Array.from(data), min: 0, max: 1 });
      return {
        count: fell.length + 1,
        attrs: [c(CANON.event, ['position', 'death'], [0, ...fell.map(() => 1)]), c(CANON.vehicleClass, ['infantry', 'tank'], [1, ...fell]), c('vehicle', ['lorry', 'boat'], [0, ...fell])],
      } as unknown as Dataset;
    };
    expect(aboutPeople(battle([0, 0, 1]))).toBe(true);
    expect(aboutPeople(battle([1, 0, 1]))).toBe(false);
  });
});
