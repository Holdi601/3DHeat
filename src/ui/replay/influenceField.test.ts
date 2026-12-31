import { afterEach, describe, expect, it } from 'vitest';
import '../../match/influenceFromStates';
import { catalogInfluences } from '../../figures/packIndexFiles';
import { installUnitCatalogs, type UnitCatalogIndex } from '../../figures/unitcatalog';
import { influencesOf } from '../../influence/store';
import { statusSpansSoon } from '../../match/statusSigns';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { fieldText, type FieldContext } from './fields';

/** One made-up hero, stunned from 2 to 8 s and with a frost effect on from 3 to 9 s. */
function match(): Dataset {
  const rows: [number, string, string][] = [[0, 'position', ''], [2, 'status', 'stunned'], [3, 'modifier', 'modifier_frost'], [8, 'status_end', 'stunned'], [9, 'modifier_end', 'modifier_frost'], [10, 'position', '']];
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  const n = rows.length;
  return {
    count: n, timeSorted: true, time: Float32Array.from(rows.map((r) => r[0])), personId: new Uint32Array(n), personLabels: ['Bramblewick'],
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    attrs: [category('event', rows.map((r) => r[1])), category('text', rows.map((r) => r[2])), category('hero', rows.map(() => 'Lantern'))],
  } as unknown as Dataset;
}

describe("a hero's label", () => {
  const team = useStore.getState().team;
  afterEach(() => {
    installUnitCatalogs(null);
    useStore.setState({ team });
  });

  it('does not say a state twice that stands under the name as a sign, and says what else is on them', () => {
    installUnitCatalogs({ version: 1, games: [{ game: 'made', items: [], influences: catalogInfluences({ modifier_frost: { name: 'Frost', of: 'moth_frost', changes: [{ what: 'attackSpeed', effect: -1, add: [-10] }] } }) ?? undefined }] } as UnitCatalogIndex);
    const d = match();
    const c = { d, person: 0, session: -1, time: 5, unit: { name: 'Bramblewick', persons: [0] } } as unknown as FieldContext;
    for (let i = 0; i < 50 && (influencesOf(d).partial || !statusSpansSoon(d)); i++);
    const says = () => fieldText(c, 'influences', () => '');
    expect(says()).toBe('▼ Frost');
    // Signs switched off: the label is the only place that says it.
    useStore.setState({ team: { ...team, abilitySigns: false } });
    expect(says()).toMatch(/Stunned.*Frost|Frost.*Stunned/);
  });
});
