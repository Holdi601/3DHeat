/**
 * Arma 3's soldiers drawn as the Arma 3 model pack's soldier of their side and role: OCAP's `Figure` column names
 * them `arma3-soldier:<side>:<role>` (`arma3SoldierUnit`), an alias of the pack's soldier units (the extractor's
 * `soldiers.py`). Without the pack the row keeps the built-in figure its type and role find; the key never
 * spells a built-in figure, and the pack's soldiers lend their model to no other game's names.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installModelPackIndex, removeFigurePack } from './figurepack';
import { figureForName } from './match';
import type { ModelPackIndex } from './modelpack';
import { FigureReplay } from './replay';
import { arma3SoldierKeys, arma3SoldierUnit } from '../data/armaUnits';

function table(cols: Record<string, string[]>): Dataset {
  const names = Object.keys(cols);
  const n = cols[names[0]].length;
  const attrs = names.map((name) => {
    const cats = [...new Set(cols[name])];
    return { name, kind: 'category', data: Uint32Array.from(cols[name].map((v) => cats.indexOf(v))), min: 0, max: cats.length - 1, categories: cats };
  });
  return { attrs, count: n, teamLabels: [] } as unknown as Dataset;
}

const soldier = (key: string, name: string, type: string) => ({
  tag: key,
  domain: 'person',
  kind: 'soldier',
  type,
  name,
  names: [key, name],
  aliases: [key, name.toLowerCase()],
});

const index: ModelPackIndex = {
  version: 1,
  packs: [
    {
      game: 'arma3',
      units: {
        b_soldier_sl_f: soldier('arma3-soldier:west:leader', 'NATO Squad Leader', 'soldier squad leader'),
        b_soldier_f: soldier('arma3-soldier:west:rifleman', 'NATO Rifleman', 'soldier rifleman'),
        o_soldier_ar_f: soldier('arma3-soldier:east:mg', 'CSAT Autorifleman', 'soldier autorifleman machine gunner'),
      },
    },
  ],
};

const ROLES = ['rifleman', 'leader', 'officer', 'mg', 'medic', 'at', 'aa', 'engineer', 'explosive', 'gl', 'marksman', 'sniper', 'spotter',
  'mgAssist', 'mat', 'repair', 'uav', 'pilot', 'helipilot', 'crew', 'civilian', 'journalist'];

/** An OCAP table's figure columns for soldiers: a figure key, the type and OCAP's role class. */
const rows = () =>
  table({
    Unit: ['', '', '', '', ''],
    Figure: ['arma3-soldier:west:leader', 'arma3-soldier:west:rifleman', 'arma3-soldier:east:mg', 'arma3-soldier:guer:medic', ''],
    Vehicle: ['', '', '', '', ''],
    Type: ['Infantry', 'Infantry', 'Infantry', 'Infantry', 'Infantry'],
    Role: ['Leader', 'Man', 'MG', 'Medic', 'Leader'],
  });

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe("Arma 3's soldiers as the pack's own", () => {
  it('a figure key spells no built-in figure', () => {
    for (const side of ['west', 'east', 'guer', 'civ']) for (const role of ROLES) expect(figureForName(`arma3-soldier:${side}:${role}`)).toBeNull();
  });

  it('without the pack, a soldier keeps the built-in figure of their type and role', () => {
    const fr = new FigureReplay();
    const d = rows();
    // Row 4 has no key: the figure rows 0..3 would get without one.
    const bare = new FigureReplay().kindOf(table({ Unit: [''], Figure: [''], Vehicle: [''], Type: ['Infantry'], Role: ['Leader'] }), 0);
    expect(bare).toBeTruthy();
    expect(fr.kindOf(d, 0)).toBe(bare);
    expect(fr.kindOf(d, 4)).toBe(bare);
    for (const r of [1, 2, 3]) {
      expect(fr.kindOf(d, r)).toBeTruthy();
      expect(fr.kindOf(d, r)).not.toContain('@model:');
    }
  });

  it("with the pack, the side's soldier of the role; a side the pack lacks keeps the built-in figure", () => {
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const fr = new FigureReplay();
    const d = rows();
    expect(fr.kindOf(d, 0)).toMatch(/@model:arma3:b_soldier_sl_f$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:arma3:b_soldier_f$/);
    expect(fr.kindOf(d, 2)).toMatch(/@model:arma3:o_soldier_ar_f$/);
    expect(fr.kindOf(d, 3)).not.toContain('@model:');
    expect(fr.kindOf(d, 4)).not.toContain('@model:');
  });

  it("lends the soldiers' models to no other name", () => {
    const before = { ...ALIASES };
    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    // The pack's own ids and aliases, also as the alias table spells them without punctuation.
    const bare = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
    const own = new Set(Object.entries(index.packs[0].units).flatMap(([id, u]) => [id, ...(u.aliases ?? [])].map(bare)));
    const lent = Object.keys(ALIASES).filter((k) => ALIASES[k] !== before[k] && /@model:arma3:/.test(ALIASES[k]) && !own.has(bare(k)));
    expect(lent).toEqual([]);
  });

  it('OCAP role classes and slot texts give the role', () => {
    expect(arma3SoldierUnit('WEST', 'Leader', 'Rifleman')).toBe('arma3-soldier:west:leader');
    expect(arma3SoldierUnit('EAST', 'ExplosiveSpecialist')).toBe('arma3-soldier:east:explosive');
    expect(arma3SoldierUnit('GUER', 'Man', 'GPMG@1-2')).toBe('arma3-soldier:guer:mg');
    expect(arma3SoldierUnit('WEST', 'Man', 'Asst. MG')).toBe('arma3-soldier:west:mgAssist');
    expect(arma3SoldierUnit('WEST', 'Man', 'GPMG Assistant')).toBe('arma3-soldier:west:mgAssist');
    expect(arma3SoldierUnit('WEST', 'Man', 'AT Assistant')).toBe('arma3-soldier:west:rifleman');
    expect(arma3SoldierUnit('WEST', 'Man', 'Rifleman (AT)')).toBe('arma3-soldier:west:at');
    expect(arma3SoldierUnit('WEST', 'Man', 'Coy Commander@Coy HQ')).toBe('arma3-soldier:west:leader');
    expect(arma3SoldierUnit('WEST', 'Man', '2IC')).toBe('arma3-soldier:west:leader');
    expect(arma3SoldierUnit('WEST', 'Man', 'IC@1-2')).toBe('arma3-soldier:west:leader');
    expect(arma3SoldierUnit('WEST', 'Man', 'CTM')).toBe('arma3-soldier:west:medic');
    expect(arma3SoldierUnit('WEST', 'Man', 'Medic (WO2)')).toBe('arma3-soldier:west:medic');
    expect(arma3SoldierUnit('WEST', 'Man', 'Combat Medical Technician Student')).toBe('arma3-soldier:west:medic');
    expect(arma3SoldierUnit('WEST', 'Man', 'Grenadier')).toBe('arma3-soldier:west:gl');
    expect(arma3SoldierUnit('WEST', 'Man', 'Pointman')).toBe('arma3-soldier:west:rifleman');
    expect(arma3SoldierUnit('WEST', 'Man', '')).toBe('arma3-soldier:west:rifleman');
    // A recording without OCAP's role class: the slot's text is the role.
    expect(arma3SoldierUnit('WEST', 'Autorifleman', 'Autorifleman')).toBe('arma3-soldier:west:mg');
    expect(arma3SoldierUnit('WEST', 'Man', 'Missile Specialist (AA)')).toBe('arma3-soldier:west:aa');
    expect(arma3SoldierUnit('WEST', 'Man', 'Missile Specialist (AT)')).toBe('arma3-soldier:west:mat');
    expect(arma3SoldierUnit('WEST', 'Man', 'MAT Gunner')).toBe('arma3-soldier:west:mat');
    expect(arma3SoldierUnit('WEST', 'Man', 'Marksman')).toBe('arma3-soldier:west:marksman');
    expect(arma3SoldierUnit('WEST', 'Man', 'Sniper (2)')).toBe('arma3-soldier:west:sniper');
    expect(arma3SoldierUnit('WEST', 'Man', 'Spotter')).toBe('arma3-soldier:west:spotter');
    expect(arma3SoldierUnit('WEST', 'Man', 'UAV Operator')).toBe('arma3-soldier:west:uav');
    expect(arma3SoldierUnit('WEST', 'Man', 'Pilot')).toBe('arma3-soldier:west:pilot');
    expect(arma3SoldierUnit('WEST', 'Man', 'Helicopter Pilot')).toBe('arma3-soldier:west:helipilot');
    expect(arma3SoldierUnit('EAST', 'Man', 'Crewman')).toBe('arma3-soldier:east:crew');
    expect(arma3SoldierUnit('WEST', 'Man', 'Logistics')).toBe('arma3-soldier:west:engineer');
    expect(arma3SoldierUnit('WEST', 'Man', 'Repair Specialist')).toBe('arma3-soldier:west:repair');
    expect(arma3SoldierUnit('WEST', 'Sniper')).toBe('arma3-soldier:west:sniper');
    // A civilian: a civilian, a pilot or a journalist, whatever else the slot says.
    expect(arma3SoldierUnit('CIV', 'Man')).toBe('arma3-soldier:civ:civilian');
    expect(arma3SoldierUnit('CIV', 'Man', 'Medic')).toBe('arma3-soldier:civ:civilian');
    expect(arma3SoldierUnit('CIVILIAN', 'Man', 'Press')).toBe('arma3-soldier:civ:journalist');
    expect(arma3SoldierUnit('CIV', 'Man', 'Civilian Pilot')).toBe('arma3-soldier:civ:pilot');
    expect(arma3SoldierUnit('UNKNOWN', 'Man')).toBe('');
    expect(arma3SoldierUnit('', 'Leader')).toBe('');
  });

  it('a role the pack has no soldier of goes to the nearest one on that side', () => {
    expect(arma3SoldierKeys('arma3-soldier:west:spotter')).toEqual([
      'arma3-soldier:west:spotter', 'arma3-soldier:west:sniper', 'arma3-soldier:west:marksman', 'arma3-soldier:west:rifleman']);
    expect(arma3SoldierKeys('arma3-soldier:civ:journalist')).toEqual(['arma3-soldier:civ:journalist', 'arma3-soldier:civ:civilian']);
    expect(arma3SoldierKeys('Arma3-Soldier:EAST:mgAssist')).toEqual(['arma3-soldier:east:mgassist', 'arma3-soldier:east:rifleman']);
    expect(arma3SoldierKeys('b_soldier_f')).toEqual([]);
    for (const r of ROLES) expect(arma3SoldierKeys(`arma3-soldier:west:${r}`).length).toBeLessThan(8);

    installModelPackIndex(CATALOG, index, FIGURES, ALIASES);
    const fr = new FigureReplay();
    const d = table({
      Unit: ['', '', '', '', '', ''],
      Figure: ['arma3-soldier:west:spotter', 'arma3-soldier:west:officer', 'arma3-soldier:east:mgAssist', 'arma3-soldier:east:medic',
        'arma3-soldier:guer:spotter', 'arma3-soldier:civ:civilian'],
      Vehicle: ['', '', '', '', '', ''],
      Type: ['Infantry', 'Infantry', 'Infantry', 'Infantry', 'Infantry', 'Infantry'],
      Role: ['Man', 'Officer', 'Man', 'Medic', 'Man', 'Man'],
    });
    // West: a spotter, no sniper or marksman: the rifleman; an officer: the squad leader.
    expect(fr.kindOf(d, 0)).toMatch(/@model:arma3:b_soldier_f$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:arma3:b_soldier_sl_f$/);
    // East has only the autorifleman: an assistant and a medic fall to the rifleman, which East lacks: the built-in.
    expect(fr.kindOf(d, 2)).not.toContain('@model:');
    expect(fr.kindOf(d, 3)).not.toContain('@model:');
    // No soldiers of that side in the pack at all: the built-in figure.
    expect(fr.kindOf(d, 4)).not.toContain('@model:');
    expect(fr.kindOf(d, 5)).not.toContain('@model:');
  });

  it("the pack's stand-in names win over the viewer's chain", () => {
    // A pack written by the extractor since 0.13.0 lists the stand-ins itself (`soldiers.py` `NEAREST`).
    const own: ModelPackIndex = {
      version: 1,
      packs: [{ game: 'arma3', units: {
        b_soldier_f: soldier('arma3-soldier:west:rifleman', 'NATO Rifleman', 'soldier rifleman'),
        b_soldier_m_f: { ...soldier('arma3-soldier:west:marksman', 'NATO Marksman', 'soldier marksman'),
          aliases: ['arma3-soldier:west:marksman', 'arma3-soldier:west:sniper', 'arma3-soldier:west:spotter', 'nato marksman'] },
        c_man_1: soldier('arma3-soldier:civ:civilian', 'Civilian', 'civilian'),
      } }],
    };
    installModelPackIndex(CATALOG, own, FIGURES, ALIASES);
    const fr = new FigureReplay();
    const d = table({ Unit: ['', '', ''], Figure: ['arma3-soldier:west:spotter', 'arma3-soldier:civ:journalist', 'arma3-soldier:west:uav'],
      Vehicle: ['', '', ''], Type: ['Infantry', 'Infantry', 'Infantry'], Role: ['Man', 'Man', 'Man'] });
    expect(fr.kindOf(d, 0)).toMatch(/@model:arma3:b_soldier_m_f$/);
    expect(fr.kindOf(d, 1)).toMatch(/@model:arma3:c_man_1$/);
    expect(fr.kindOf(d, 2)).toMatch(/@model:arma3:b_soldier_f$/);
  });
});
