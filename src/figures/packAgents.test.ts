/**
 * Counter-Strike 2's `agent` column (the pawn's model, as the converter names it: `ctm_sas`) draws the pack's own
 * agent; an agent the pack lacks, an empty value or no pack at all leaves the player the soldier with the row's gun,
 * as before the column - never a box, never a figure a spelling happens to match.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, removeFigurePack } from './figurepack';
import type { ModelPackIndex } from './modelpack';
import { modelUse } from './modelUse';
import { FigureReplay, dataPackGame } from './replay';

function table(cols: Record<string, string[]>): Dataset {
  const names = Object.keys(cols);
  const n = cols[names[0]].length;
  const attrs = names.map((name) => {
    const cats = [...new Set(cols[name])];
    return { name, kind: 'category', data: Uint32Array.from(cols[name].map((v) => cats.indexOf(v))), min: 0, max: cats.length - 1, categories: cats };
  });
  return { attrs, count: n, teamLabels: [], personId: Uint32Array.from({ length: n }, (_, i) => i), personLabels: cols[names[0]].map((_, i) => `p${i}`) } as unknown as Dataset;
}

const index: ModelPackIndex = {
  version: 1,
  packs: [
    {
      game: 'cs2',
      units: {
        ctm_sas: { tag: 'a', domain: 'person', kind: 'agent', name: 'ctm_sas' },
        tm_phoenix: { tag: 'b', domain: 'person', kind: 'agent', name: 'tm_phoenix' },
      },
    },
  ],
};

const rows = () =>
  table({
    agent: ['ctm_sas', 'tm_phoenix', 'tm_unknown_variantz', ''],
    weapon: ['AK-47', 'M4A4', 'AWP', 'Glock-18'],
    side: ['CT', 'T', 'T', 'CT'],
  });

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe("Counter-Strike 2's agent column", () => {
  it("draws the pack's own agent and leaves the rest to the soldier with the row's gun", () => {
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const d = rows();
    const fr = new FigureReplay();
    expect(dataPackGame(d)).toBe('cs2');
    expect(fr.kindOf(d, 0)).toMatch(/@model:cs2:ctm_sas$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:cs2:tm_phoenix$/);
    expect(fr.kindOf(d, 2)).toBeNull();
    expect(fr.kindOf(d, 3)).toBeNull();
    // Null kinds fall back to the soldier, not to the box of a unit the data names but nothing matches.
    expect(fr.knowsTypes(d)).toBe(false);
    expect(fr.soldierKind(d, 2)).not.toBe('soldier');
    // The Unit models panel counts the players, two of them drawn as the game's own models.
    expect(modelUse(d, 'cs2')).toEqual({ units: 2, models: 2, borrowed: 0 });
  });

  it('without a pack, every player is the soldier with their gun', () => {
    const d = rows();
    const fr = new FigureReplay();
    for (let r = 0; r < 4; r++) expect(fr.kindOf(d, r)).toBeNull();
    expect(fr.knowsTypes(d)).toBe(false);
  });
});
