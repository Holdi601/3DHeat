import { describe, expect, it } from 'vitest';
import { figureFor } from '../match';
import { CATALOG } from '../catalog';
import { extent } from '../kit';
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

describe('round 49: own figures', () => {
  it.each([
    ['Antonov An-2', 'Plane', 'an-2'],
    ['Antonov An-2 (Unarmed)', 'Plane', 'an-2'],
    // Tacview's landing places: before, every one an emplaced gun.
    ['Invisible FARP', 'Ground+Static+Aerodrome', 'helipad'],
    ['FARP', 'Ground+Static+Aerodrome', 'farp'],
    ['FARP_SINGLE_01', 'Ground+Static+Aerodrome', 'farp-pad'],
    ['SINGLE_HELIPAD', 'Ground+Static+Aerodrome', 'helipad'],
    ['Oil rig', 'Ground+Static+Aerodrome', 'oil-platform'],
    ['Gas platform', 'Ground+Static+Aerodrome', 'gas-platform'],
    ['', 'Ground+Static+Aerodrome', 'helipad'],
  ])('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type, 'artillery'])).toBe(figure);
  });

  it('a static that is no landing place keeps the emplaced gun', () => {
    expect(figureFor([''], ['Ground+Static'])).toBe('emplacement-gun');
  });

  it('builds them at their sizes', () => {
    // The An-2 at its published span and about its length (the spinner ahead of the 12.4 m); a biplane, four blades.
    const an2 = extent(CATALOG['an-2'].build());
    expect(CATALOG['an-2'].domain).toBe('air');
    expect(an2.width).toBeCloseTo(18.18, 1);
    expect(an2.length).toBeGreaterThan(12.3);
    expect(an2.length).toBeLessThan(13.0);
    expect(an2.height).toBeGreaterThan(4.0);
    expect(an2.height).toBeLessThan(4.6);
    // Pads lie flat; the FARP spreads four of them; the platforms stand on the water, the oil one taller by its derrick.
    const pad = extent(CATALOG.helipad.build());
    expect(pad.length).toBeCloseTo(20, 0);
    expect(pad.height).toBeLessThan(0.5);
    expect(extent(CATALOG.farp.build()).length).toBeCloseTo(56, 0);
    const oil = CATALOG['oil-platform'].build();
    const gas = CATALOG['gas-platform'].build();
    expect(extent(oil).width).toBeGreaterThan(40);
    expect(extent(oil).height).toBeGreaterThan(extent(gas).height + 20);
    for (const f of ['helipad', 'farp-pad', 'farp', 'oil-platform', 'gas-platform']) expect(CATALOG[f].domain).toBe('ground');
  });
});

describe('round 49: squad roles and Arma 3 statics', () => {
  it.each([
    // Arma 3's role column: before, every one the plain soldier.
    ['Leader', 'squad-leader'],
    ['MG', 'machine-gunner'],
    ['Officer', 'officer'],
    ['Engineer', 'engineer'],
    ['ExplosiveSpecialist', 'explosive-specialist'],
    ['Man', 'soldier'],
  ])('role %s is drawn as %s', (role, figure) => {
    expect(figureFor(['', ''], ['Infantry', role, 'infantry'])).toBe(figure);
  });

  it('builds the roles as people with their gear', () => {
    const soldier = CATALOG.soldier.build();
    for (const f of ['squad-leader', 'machine-gunner', 'officer', 'engineer', 'explosive-specialist']) {
      const t = CATALOG[f].build();
      expect(CATALOG[f].domain, f).toBe('person');
      expect(extent(t).height, f).toBeGreaterThan(1.6);
      // Each looks different from the plain soldier.
      expect(t.triangles, f).not.toBe(soldier.triangles);
    }
    // The leader's antenna stands over the head; the engineer's detector reaches ahead of the feet.
    expect(extent(CATALOG['squad-leader'].build()).height).toBeGreaterThan(extent(soldier).height + 0.5);
    expect(CATALOG.engineer.build().max[0]).toBeGreaterThan(soldier.max[0] + 0.1);
  });

  it.each([
    ['L118_Arid', 'Static weapon', 'l118-light-gun'],
    ['M6', 'Mortar', 'mortar'],
    ['DShKM', 'Static weapon', 'emplacement-mg'],
    ['DShKM (Anti-Air)', 'Static weapon', 'emplacement-mg'],
    ['GMC Truck', 'Truck', 'gmc-cckw'],
    ['AN/MPQ-105 Radar', 'Static weapon', 'nasams-mpq-64-sentinel'],
  ])('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type])).toBe(figure);
  });
});
