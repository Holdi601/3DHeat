import { describe, expect, it } from 'vitest';
import { figureFor } from '../match';
import { CATALOG } from '../catalog';
import { extent } from '../kit';
import { buildPerson } from '../infantry';

/**
 * Round 50: Arma 3 rows that drew no figure (map markers), the wrong kind of thing (an AA soldier as the kneeling
 * MANPADS emplacement) or the plain truck (ATMP, Husky, Pinzgauer, Land Cruiser).
 */
describe('round 50: Arma 3', () => {
  it("OCAP's map markers are pins; the mission's own rows stay without a figure", () => {
    expect(figureFor(['', ''], ['Marker', '', 'other'])).toBe('waypoint');
    expect(CATALOG.waypoint.domain).toBe('marker');
    expect(figureFor(['', ''], ['Mission', '', 'other'])).toBeNull();
    // Only the whole word: a type that only contains it is not a map marker.
    expect(figureFor([], ['MarkerLight'])).not.toBe('waypoint');
  });

  it.each([
    ['AA', 'aa-specialist'],
    ['GL', 'grenadier'],
  ])('role %s is a person: %s', (role, figure) => {
    const f = figureFor(['', ''], ['Infantry', role, 'infantry']);
    expect(f).toBe(figure);
    // Before, the AA role drew the MANPADS emplacement: a ground figure for a person.
    expect(CATALOG[f!].domain).toBe('person');
  });

  it('builds the AA specialist with the launch tube aimed up, the grenadier with the launcher under the rifle', () => {
    const soldier = CATALOG.soldier.build();
    const aa = CATALOG['aa-specialist'].build();
    const gl = CATALOG.grenadier.build();
    // The 1.52 m tube reaches well behind the back and rises over the helmet.
    expect(aa.min[0]).toBeLessThan(soldier.min[0] - 0.2);
    expect(extent(aa).height).toBeGreaterThan(extent(soldier).height + 0.2);
    expect(gl.triangles).not.toBe(soldier.triangles);
    // Crouching and lying down they still carry it (the stance comes from the data).
    for (const stance of ['crouch', 'prone'] as const) {
      for (const carry of ['manpads', 'gl'] as const) {
        const plain = buildPerson({ stance, carry: 'none' });
        expect(buildPerson({ stance, carry }).triangles, `${carry} ${stance}`).toBeGreaterThan(plain.triangles);
      }
    }
  });

  it.each([
    ['ATMP Resupply Woodland', 'supacat-atmp'],
    ['ATMP Casevac Woodland', 'supacat-atmp'],
    ['ATMP Low Profile Woodland', 'supacat-atmp'],
    ['Husky Passenger GPMG (Green)', 'husky-tsv'],
    ['Husky Passenger HMG (Green)', 'husky-tsv'],
    ['Pinzgauer 716 Woodland', 'pinzgauer-716'],
    ['Pinzgauer 718 Woodland', 'pinzgauer-718'],
    ['Landcruiser', 'pickup'],
    ['Land Cruiser KADDB (NSV)', 'technical-hmg'],
    ['Pinzgauer 716 SF', 'pinzgauer-716'],
  ])('%s is drawn as %s, not the plain truck', (name, figure) => {
    expect(figureFor(['', name], ['Car', '', 'truck'])).toBe(figure);
  });

  it.each([
    // Published length, width, height (metres).
    ['supacat-atmp', 3.44, 2.03, 1.85],
    ['husky-tsv', 6.4, 2.44, 2.31],
    ['pinzgauer-716', 4.07, 1.8, 2.05],
    ['pinzgauer-718', 5.04, 1.8, 2.05],
  ])('%s is built at its published size', (name, length, width, height) => {
    const e = extent(CATALOG[name].build());
    expect(CATALOG[name].domain).toBe('ground');
    expect(e.length).toBeGreaterThan(length * 0.95);
    expect(e.length).toBeLessThan(length * 1.06);
    expect(e.width).toBeGreaterThan(width * 0.9);
    expect(e.width).toBeLessThan(width * 1.12);
    // Height without the Husky's gun ring (about 0.4 m over the roof).
    expect(e.height).toBeGreaterThan(height * 0.9);
    expect(e.height).toBeLessThan(height + (name === 'husky-tsv' ? 0.5 : 0.15));
  });
});

describe('round 50: Dota 2 map fixtures', () => {
  it.each([
    ['npc_dota_lantern', 'CDOTA_NPC_Lantern', 'moba-ward'],
    ['npc_dota_xp_fountain', 'CDOTA_BaseNPC_XP_Fountain', 'moba-shrine'],
    ['28346_npc_dota_lotus_pool_dire', 'CDOTA_BaseNPC_LotusPool', 'moba-shrine'],
  ])('%s (%s) is drawn as %s', (name, cls, figure) => {
    expect(figureFor([name], [cls, 'infantry'])).toBe(figure);
  });

  it('invisible helpers stay without a figure', () => {
    for (const [name, cls] of [['npc_dota_thinker', 'CDOTA_BaseNPC'], ['npc_dota_base_blocker', 'CDOTA_NPC_BaseBlocker']]) expect(figureFor([name], [cls, 'other'])).toBeNull();
  });
});
