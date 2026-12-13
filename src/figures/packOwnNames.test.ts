/**
 * A recording's own game's pack model found by the names the recording gives: a hero column's plain name ("Mirana",
 * which the built-in catalogue maps to its own figure first) and Dota 2's entity names for the map's buildings and
 * wards, which differ from the pack's unit ids. Found by the coverage report (`packCoverage.test.ts`): Dota heroes
 * and buildings were drawn as built-in figures although the pack had them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, packIdVariants, removeFigurePack } from './figurepack';
import type { ModelPackIndex } from './modelpack';
import { FigureReplay } from './replay';

function table(cols: Record<string, string[]>): Dataset {
  const names = Object.keys(cols);
  const n = cols[names[0]].length;
  const attrs = names.map((name) => {
    const cats = [...new Set(cols[name])];
    return { name, kind: 'category', data: Uint32Array.from(cols[name].map((v) => cats.indexOf(v))), min: 0, max: cats.length - 1, categories: cats };
  });
  return { attrs, count: n, teamLabels: [] } as unknown as Dataset;
}

const index: ModelPackIndex = {
  version: 1,
  packs: [
    {
      game: 'dota',
      units: {
        mirana: { tag: 'a', domain: 'person', kind: 'hero', name: 'Mirana', aliases: ['npc_dota_hero_mirana', 'Mirana'] },
        axe: { tag: 'b', domain: 'person', kind: 'hero', name: 'Axe', aliases: ['npc_dota_hero_axe', 'Axe'] },
        goodguys_tower3_bot: { tag: 'c', domain: 'person', kind: 'building', aliases: ['npc_dota_goodguys_tower3_bot'] },
        goodguys_melee_rax_mid: { tag: 'd', domain: 'person', kind: 'building', aliases: ['npc_dota_goodguys_melee_rax_mid'] },
        badguys_tower4: { tag: 'e', domain: 'person', kind: 'building', aliases: ['npc_dota_badguys_tower4'] },
        observer_wards: { tag: 'f', domain: 'person', kind: 'ward' },
        watch_tower: { tag: 'g', domain: 'person', kind: 'unit' },
      },
    },
  ],
};

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe("a recording's own pack model by the names it gives", () => {
  it('finds a hero by the hero column\'s plain name, not only by the built-in figure that name stands for', () => {
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const d = table({ hero: ['Mirana', 'Axe', 'Crystal Maiden'] });
    const fr = new FigureReplay();
    expect(fr.kindOf(d, 0)).toMatch(/@model:dota:mirana$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:dota:axe$/);
    // A hero the pack lacks keeps the built-in figure.
    expect(fr.kindOf(d, 2)).toBe('dota-crystal-maiden');
  });

  it("finds Dota 2's buildings and wards by their entity names", () => {
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const d = table({
      name: ['npc_dota_hero_axe', 'dota_goodguys_tower3_bot', 'good_rax_melee_mid', 'dota_badguys_tower4_top', 'npc_dota_ward_base', 'npc_dota_watch_tower_top'],
    });
    const fr = new FigureReplay();
    const got = [0, 1, 2, 3, 4, 5].map((r) => fr.kindOf(d, r)?.replace(/^.*@model:dota:/, ''));
    expect(got).toEqual(['axe', 'goodguys_tower3_bot', 'goodguys_melee_rax_mid', 'badguys_tower4', 'observer_wards', 'watch_tower']);
  });

  it("draws a DCS recording's ejected pilot (`Pilot`, the F-16's `PILOT_F16`) as the pack's pilot under his canopy", () => {
    installModelPackIndex(CATALOG, {
      version: 1,
      packs: [
        { game: 'dcs', units: { pilot_parashut: { tag: 'p', domain: 'person', kind: 'parachutist', name: 'Ejected pilot', aliases: ['PILOT_F16'] }, 'F-16C_50': { tag: 'q', domain: 'air', kind: 'fighter' } } },
      ],
    }, FIGURES, ALIASES);
    const d = table({ name: ['Pilot', 'PILOT_F16', 'F-16C_50'], type: ['Ground+Light+Human+Air+Parachutist', 'Ground+Light+Human+Air+Parachutist', 'Air+FixedWing'] });
    const fr = new FigureReplay();
    expect(fr.kindOf(d, 0)).toMatch(/@model:dcs:pilot_parashut$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:dcs:pilot_parashut$/);
    // Only a DCS recording's pilot: elsewhere `Pilot` is a soldier on foot.
    expect(packIdVariants('dcs', 'Pilot')).toEqual(['pilot', 'pilot_parashut']);
    expect(packIdVariants('arma3', 'Pilot')).toEqual(['pilot']);
  });

  it('tries the name as given first, and other games\' names only as given', () => {
    expect(packIdVariants('dota', 'Dota_GoodGuys_Tower1_Top')).toEqual(['dota_goodguys_tower1_top', 'goodguys_tower1_top']);
    expect(packIdVariants('dota', 'good_rax_range_bot')).toEqual(['good_rax_range_bot', 'goodguys_range_rax_bot']);
    expect(packIdVariants('warthunder', 'dota_x')).toEqual(['dota_x']);
  });
});
