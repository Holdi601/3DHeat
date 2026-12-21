import { beforeEach, describe, expect, it } from 'vitest';
import { ANY, keepAbilityHeat, useAbilityHeat } from './abilityHeatStore';
import { useStore } from './store';
import type { Dataset, FilterSpec } from './types';

const words = (name: string, w: string[]) => {
  const categories = [...new Set(w)];
  return { name, kind: 'category', categories, data: Uint32Array.from(w.map((x) => categories.indexOf(x))) };
};
/** Two casts of a made-up hero, the second without a point. */
const loaded = (id: string) =>
  ({
    id, name: id, count: 3, timeSorted: true, px: Float32Array.of(1, 2, 3), py: new Float32Array(3), pz: new Float32Array(3), time: Float32Array.of(1, 2, 3),
    personId: new Uint32Array(3), personLabels: ['A'], teamLabels: [], sessionLabels: [], bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 },
    attrs: [words('event', ['ability', 'ability', 'position']), words('text', ['ember_ring', 'lamp_oil', '']), words('other', ['', '', '']),
      ...['toX', 'toY', 'toZ'].map((name) => ({ name, kind: 'number', data: Float32Array.of(7, NaN, NaN) }))],
  }) as unknown as Dataset;
const FILTERS: FilterSpec[] = [{ kind: 'persons', allowed: [0] }];

describe('the ability heat in place of the loaded data', () => {
  let d: Dataset;
  beforeEach(() => {
    d = loaded('a');
    useAbilityHeat.setState({ standing: null, count: 0, without: 0 });
    useStore.setState({ dataset: d, filters: FILTERS, mode: 'heat-simple' });
  });
  const now = () => useStore.getState();

  it('shows the casts and says how many have no point', () => {
    useAbilityHeat.getState().show(ANY, 'landed');
    expect([now().dataset!.count, now().dataset!.px[0], now().filters]).toEqual([1, 7, []]);
    expect(useAbilityHeat.getState()).toMatchObject({ count: 1, without: 1 });
    // Another choice is made from the loaded data, not from the casts shown.
    useAbilityHeat.getState().show(ANY, 'cast');
    expect(now().dataset!.count).toBe(2);
    useAbilityHeat.getState().back();
    expect([now().dataset, now().filters]).toEqual([d, FILTERS]);
  });

  it('gives the replay and other tabs the loaded data back', () => {
    for (const leave of [() => useStore.setState({ mode: 'team' }), () => {}]) {
      useStore.setState({ dataset: d, filters: FILTERS, mode: 'heat-simple' });
      useAbilityHeat.getState().show(ANY, 'cast');
      keepAbilityHeat(true);
      expect(now().dataset).not.toBe(d);
      leave();
      keepAbilityHeat(now().mode !== 'heat-simple');
      expect([now().dataset, now().filters]).toEqual([d, FILTERS]);
    }
  });

  it('leaves a new load alone', () => {
    useAbilityHeat.getState().show(ANY, 'cast');
    const next = loaded('b');
    useStore.setState({ dataset: next, filters: [] });
    keepAbilityHeat(true);
    useAbilityHeat.getState().back();
    expect(now().dataset).toBe(next);
  });

  it('keeps the loaded data where nothing can be shown', () => {
    useAbilityHeat.getState().show({ ...ANY, ability: 'lamp_oil' }, 'landed');
    expect(now().dataset).toBe(d);
    expect(useAbilityHeat.getState()).toMatchObject({ standing: null, count: 0, without: 1 });
  });
});
