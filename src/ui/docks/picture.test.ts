import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { filterWords, fullFrom, pictureWords } from './picture';

const d = {
  name: 'made up',
  count: 1,
  time: new Float32Array(1),
  timeRange: [10, 610],
  teamLabels: ['Ilex', 'Varn'],
  personLabels: ['Juno', 'Mara', 'Nyx', 'Bex', 'Tomke'],
  attrs: [{ name: 'Weapon', kind: 'category', categories: ['', 'rifle', 'pistol', 'knife', 'bow'], data: new Uint32Array(1), min: 0, max: 4 }],
} as unknown as Dataset;

afterEach(() => useStore.setState({ dataset: null, filters: [], teamVisibility: {}, mode: 'heat-simple' }));

describe('the line on a picture', () => {
  it('names the filters in words', () => {
    expect(filterWords(d, { kind: 'categories', column: 'Weapon', allowed: [1, 2] })).toBe('Weapon: rifle, pistol');
    expect(filterWords(d, { kind: 'categories', column: 'Weapon', allowed: [1, 2, 3, 4] })).toBe('Weapon: rifle, pistol, knife +1');
    expect(filterWords(d, { kind: 'persons', allowed: [0] })).toBe('Juno');
    expect(filterWords(d, { kind: 'persons', allowed: [0, 1, 2, 3] })).toBe('without 1 players');
  });

  it('has the scale of the bar, its bright end where the handle stands', () => {
    expect(fullFrom('62.5%')).toBe(0.625);
    expect(fullFrom('')).toBe(1);
    expect(fullFrom('140%')).toBe(1);
  });

  it('says the time shown and the hidden teams, so the picture stands by itself', () => {
    useStore.setState({ dataset: d, mode: 'heat-simple', teamVisibility: { 1: false }, filters: [{ kind: 'persons', allowed: [2] }] });
    useStore.getState().patchTimeline({ mode: 'all' });
    expect(pictureWords(0)).toEqual({ title: 'made up', rest: ['Heat', 'Whole matches', 'without Varn', 'Nyx'] });
    useStore.getState().patchTimeline({ mode: 'play', window: 'fixed', span: [220, 430] });
    expect(pictureWords(100).rest[1]).toBe('03:30 to 07:00');
    useStore.getState().patchTimeline({ window: 'cumulative' });
    expect(pictureWords(130).rest[1]).toBe('Up to now: 02:00');
  });
});
