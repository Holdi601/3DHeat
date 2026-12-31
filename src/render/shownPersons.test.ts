import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '../state/store';
import { Engine } from './engine';

/**
 * Which people the page writes tags for (ReplayOverlay's events): with a side switched off, its deaths were still
 * tagged and counted at the others' tags, over units that were not drawn.
 */
describe('the people shown', () => {
  const before = { teamVisibility: useStore.getState().teamVisibility, filters: useStore.getState().filters };
  afterEach(() => useStore.setState(before));

  it('go by the legend and by the filters', () => {
    const engine = Object.create(Engine.prototype) as Engine;
    Object.assign(engine, { dataset: { personTeam: Uint16Array.from([0, 1, 1]), personLabels: ['a', 'b', 'c'], attrs: [] } });
    const shown = () => [0, 1, 2].filter(engine.shownPersons());
    useStore.setState({ teamVisibility: {}, filters: [] });
    expect(shown()).toEqual([0, 1, 2]);
    useStore.setState({ teamVisibility: { 0: false } });
    expect(shown()).toEqual([1, 2]);
    useStore.setState({ teamVisibility: {}, filters: [{ kind: 'teams', allowed: [0] }] });
    expect(shown()).toEqual([0]);
    useStore.setState({ filters: [{ kind: 'persons', allowed: [2] }] });
    expect(shown()).toEqual([2]);
  });
});
