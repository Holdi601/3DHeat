import { describe, expect, it } from 'vitest';
import { figureFor } from '../match';
import { FigureReplay } from '../replay';
import type { Dataset } from '../../state/types';

/**
 * Round 49: rows that drew a plain figure or none because a column said too little.
 */
const cat = (name: string, labels: string[], ids: number[]) => ({ name, kind: 'category', data: Uint32Array.from(ids), min: 0, max: labels.length - 1, categories: labels });

describe('round 49: converter gaps', () => {
  it("War Thunder's nameless rail wagons (type unit_loader) are wagons", () => {
    expect(figureFor([''], ['ground', 'unit_loader', 'other'])).toBe('rail-boxcar');
    expect(figureFor([], ['unit_loader'])).toBe('rail-boxcar');
    // A word that only contains it is not one.
    expect(figureFor([], ['ammo_unit_loader_crate'])).toBeNull();
  });

  it("Dota's creeps by their unit name when the entity's own name only says creep", () => {
    expect(figureFor(['npc_dota_creep_lane', 'npc_dota_creep_goodguys_ranged'], ['CDOTA_BaseNPC_Creep_Lane'])).toBe('moba-creep-ranged');
    expect(figureFor(['npc_dota_creep_lane', 'npc_dota_creep_badguys_melee'], ['CDOTA_BaseNPC_Creep_Lane'])).toBe('moba-creep-melee');
    expect(figureFor(['npc_dota_creep_lane', 'npc_dota_creep_badguys_flagbearer'], ['CDOTA_BaseNPC_Creep_Lane'])).toBe('moba-creep-melee');
    expect(figureFor(['npc_dota_creep_neutral', 'npc_dota_neutral_kobold'], ['CDOTA_BaseNPC_Creep_Neutral'])).toBe('moba-creature');
    // Without it (tables converted before), the class still gives the creep.
    expect(figureFor(['npc_dota_creep_lane'], ['CDOTA_BaseNPC_Creep_Lane'])).toBe('moba-creep-melee');
  });

  it("a CS2 view table's weapon column alone (no side) gives the soldier their gun", () => {
    const d = {
      count: 3,
      px: new Float32Array(3),
      py: new Float32Array(3),
      pz: new Float32Array(3),
      personId: new Uint32Array([0, 1, 2]),
      attrs: [cat('weapon', ['AK-47', 'AWP', 'Glock-18', 'Karambit'], [0, 1, 2])],
    } as unknown as Dataset;
    const fr = new FigureReplay();
    expect(fr.knowsTypes(d)).toBe(false);
    const kinds = [0, 1, 2].map((r) => fr.soldierKind(d, r));
    expect(kinds.every((k) => k !== 'soldier')).toBe(true);
    expect(new Set(kinds).size).toBe(3);
  });

  it('reads a unitName column as a name', () => {
    const d = {
      count: 2,
      px: new Float32Array(2),
      py: new Float32Array(2),
      pz: new Float32Array(2),
      personId: new Uint32Array([0, 1]),
      attrs: [
        cat('name', ['npc_dota_creep_lane'], [0, 0]),
        cat('unitName', ['npc_dota_creep_goodguys_ranged', 'npc_dota_creep_goodguys_melee'], [0, 1]),
        cat('class', ['CDOTA_BaseNPC_Creep_Lane'], [0, 0]),
      ],
    } as unknown as Dataset;
    const fr = new FigureReplay();
    expect(fr.kindOf(d, 0)).toBe('moba-creep-ranged');
    expect(fr.kindOf(d, 1)).toBe('moba-creep-melee');
  });
});
