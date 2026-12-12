import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';
import { extent } from '../kit';

/**
 * Round 46: the last unidentified Tacview weapons (the TOS-1A's rocket, the Su-25T/TM pods, the BL755's bomblet), and the hero arena
 * games' other units - Deadlock's by engine class on the type column, Dota 2's by unit name.
 */
const EXPECTED: [string[], string[], string | null][] = [
  // Tacview (DCS): the TOS-1A's MO.1.01.04M, the Kopyo radar pod and the MPS-410 jamming pod dropped.
  [['MO_10104M'], ['Weapon+Rocket'], 'mo-1-01-04m'],
  [['Kopyo'], ['Weapon+Bomb'], 'litening-pod'],
  [['MPS-410'], ['Weapon+Bomb'], 'sorbtsiya-pod'],
  [['HEAT'], ['Weapon+Bomb'], 'bomblet'],
  [['HEAT'], [], null],
  // Deadlock's units table: unit, name, class.
  [['Trooper #2048', 'Trooper'], ['CNPC_Trooper'], 'moba-trooper'],
  [['Neutral #2399', 'Neutral'], ['CNPC_TrooperNeutral'], 'moba-creature'],
  [['Neutral #2400', 'Neutral'], ['CNPC_Neutral_Bug'], 'moba-critter'],
  [['Guardian #1850', 'Guardian'], ['CNPC_TrooperBoss'], 'moba-giant'],
  [['Base Guardian #1796', 'Base Guardian'], ['CNPC_BarrackBoss'], 'moba-giant'],
  [['Walker #1769', 'Walker'], ['CNPC_Boss_Tier2'], 'walker'],
  [['Patron #1764', 'Patron'], ['CNPC_Boss_Tier3'], 'moba-patron'],
  [['Boss Tier3Core #1', 'Boss Tier3Core'], ['CNPC_Boss_Tier3Core'], 'moba-ancient'],
  [['Base sentry #1845', 'Base sentry'], ['CNPC_BaseDefenseSentry'], 'moba-sentry'],
  [['ShieldedSentry #1', 'ShieldedSentry'], ['CNPC_ShieldedSentry'], 'moba-sentry'],
  [['Shrine #1847', 'Shrine'], ['CCitadel_Destroyable_Building'], 'moba-shrine'],
  [['Mid-Boss #1', 'Mid-Boss'], ['CNPC_MidBoss'], 'moba-boss'],
  [['Neutral SinnersSacrifice #1', 'Neutral SinnersSacrifice'], ['CNPC_Neutral_SinnersSacrifice'], 'moba-vault'],
  [['FamiliarHelper #1', 'FamiliarHelper'], ['CNPC_FamiliarHelper'], 'moba-critter'],
  // Dota 2's units table: unit, name, class.
  [['npc_dota_creep_goodguys_melee #300', 'npc_dota_creep_goodguys_melee'], ['CDOTA_BaseNPC_Creep_Lane'], 'moba-creep-melee'],
  [['npc_dota_creep_badguys_ranged_upgraded'], ['CDOTA_BaseNPC_Creep_Lane'], 'moba-creep-ranged'],
  [['npc_dota_badguys_siege'], ['CDOTA_BaseNPC_Creep_Siege'], 'moba-creep-siege'],
  [['npc_dota_goodguys_tower3_mid'], ['CDOTA_BaseNPC_Tower'], 'moba-tower'],
  [['npc_dota_badguys_range_rax_top'], ['CDOTA_BaseNPC_Barracks'], 'moba-barracks'],
  [['npc_dota_goodguys_fort'], ['CDOTA_BaseNPC_Fort'], 'moba-ancient'],
  [['npc_dota_roshan'], ['CDOTA_Unit_Roshan'], 'moba-boss'],
  [['npc_dota_observer_wards'], ['CDOTA_NPC_Observer_Ward'], 'moba-ward'],
  [['npc_dota_sentry_wards'], ['CDOTA_NPC_Observer_Ward_TrueSight'], 'moba-ward'],
  [['npc_dota_courier'], ['CDOTA_Unit_Courier'], 'moba-courier'],
  [['npc_dota_neutral_centaur_khan'], ['CDOTA_BaseNPC_Creep_Neutral'], 'moba-creature'],
  [['npc_dota_lone_druid_bear1'], [], 'moba-creature'],
  [['npc_dota_watch_tower'], [], 'watch-tower'],
  // A hero is their own figure (round 47, `dotaHeroes.ts`), never a creep's; one not known is nothing.
  [['npc_dota_hero_axe'], [], 'dota-axe'],
  [['npc_dota_hero_not_a_hero'], [], null],
  // Plain words other games use stay theirs: no class, no arena figure.
  [['Trooper'], [], null],
  [['Guardian'], ['Ground+Vehicle'], 'truck'],
];

describe('round 46 figures', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (names, types, figure) => {
    expect(figureFor(names, types)).toBe(figure);
  });

  it('builds the arena units at their sizes', () => {
    // Tallest extent (m): a person, a giant, the Patron, a tower, a ward; longest for the beasts.
    const tall: [string, number][] = [['moba-trooper', 1.85], ['moba-giant', 5.5], ['moba-patron', 9], ['moba-tower', 10.8], ['moba-ward', 1.5]];
    const off: string[] = [];
    for (const [name, h] of tall) {
      const e = extent(CATALOG[name].build());
      if (Math.abs(e.height - h) / h > 0.15) off.push(`${name} ${e.height.toFixed(2)} (${h})`);
    }
    const boss = extent(CATALOG['moba-boss'].build());
    const critter = extent(CATALOG['moba-critter'].build());
    expect(boss.length).toBeGreaterThan(5);
    expect(critter.length).toBeLessThan(1.2);
    expect(off).toEqual([]);
  });

  it('builds the TOS-1A rocket at its published length', () => {
    const e = extent(CATALOG['mo-1-01-04m'].build());
    expect(Math.abs(Math.max(e.length, e.width, e.height) - 3.72)).toBeLessThan(0.15);
  });
});
