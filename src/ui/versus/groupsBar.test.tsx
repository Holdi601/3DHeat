// The legend of groups each in their colour on the map (no. 26 / R3-7): one dot a group, in the map's colour.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { groupCss } from '../../render/colors';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { groupsRecipe, groupsSplit, keepPair } from '../../versus/pair';
import { PairBar } from './PairBar';

describe('the groups bar', () => {
  it('names every group with the colour the map gives it and its moments, hidden ones struck through, and what a moment in two counts to', () => {
    const ds = { py: new Float32Array(6), count: 6 } as unknown as Dataset;
    const recipe = groupsRecipe(
      [
        { label: 'Ridge', filter: '' },
        { label: 'Ford', filter: '' },
        { label: 'Bridge', filter: '' },
      ],
      [],
    );
    const split = groupsSplit(recipe, [1]);
    keepPair(ds, split.column, Uint8Array.from([1, 1, 2, 3, 0, 3]), { groups: 3, multi: 2 });
    Object.assign(useStore.getInitialState(), { mode: 'heat-teams', split, dataset: ds });
    const html = renderToStaticMarkup(<PairBar />);
    expect(html).toContain('data-testid="groups-bar"');
    expect(html.match(/data-testid="groups-side"/g)).toHaveLength(3);
    for (let i = 0; i < 3; i++) expect(html).toContain(`background:${groupCss(i, 3)}`);
    expect(html).toMatch(/groups-side off[^>]*aria-pressed="false"[^>]*title="Show Ford again"/);
    expect(html).toContain('2 moments are in more than one group');
    expect(html).toContain('data-testid="pair-back"');
  });
});
