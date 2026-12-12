/**
 * The hero arena games' other units (`../moba.ts`): Dota 2's creeps, towers,
 * barracks, Ancients, Roshan, wards, couriers and jungle creatures, and
 * Deadlock's troopers, Guardians, Walkers, Patron, shrines, sentries and
 * neutrals. Their tables name them by the game's unit names (Dota's
 * `npc_dota_creep_goodguys_melee`, `mobaFigure` below) and by engine class
 * (`class:` aliases, matched exactly on the type column: Deadlock's
 * `CNPC_Trooper`, Dota's `CDOTA_BaseNPC_Tower`), never by plain words such as
 * "Trooper" or "Guardian" that other games use for other things.
 */

import type { FigureEntry } from '../catalog';
import type { SpecSet } from './index';
import { buildMoba, type MobaKind } from '../moba';

const F: Record<string, FigureEntry> = {};
const add = (kind: MobaKind, domain: FigureEntry['domain'], cls: string) => {
  F[`moba-${kind}`] = { domain, cls, build: () => buildMoba(kind) };
};
add('trooper', 'person', 'soldier');
add('creep-melee', 'person', 'soldier');
add('creep-ranged', 'person', 'soldier');
add('creep-siege', 'ground', 'towed-gun');
add('giant', 'person', 'giant');
add('patron', 'person', 'giant');
add('creature', 'person', 'creature');
add('critter', 'person', 'creature');
add('boss', 'person', 'creature');
add('courier', 'person', 'creature');
add('tower', 'ground', 'building');
add('sentry', 'ground', 'emplacement-mg');
add('barracks', 'ground', 'building');
add('shrine', 'ground', 'building');
add('ancient', 'ground', 'building');
add('ward', 'ground', 'building');
add('vault', 'ground', 'building');
add('effigy', 'ground', 'building');
add('shop', 'ground', 'building');
add('hall-of-fame', 'ground', 'building');
add('poogie', 'person', 'creature');

/** Engine classes (lower case) to figures: looked up on type columns only, exactly. */
const CLASSES: Record<string, string> = {
  // Deadlock: lane troopers, the jungle's neutrals and bugs, the Guardian (TrooperBoss) and Base Guardians
  // (BarrackBoss), the Walker (Boss_Tier2, the generic walker), the Patron and its core, sentries, shrines,
  // the Mid-Boss, Sinner's Sacrifice and Rem's familiar.
  cnpc_trooper: 'moba-trooper',
  cnpc_trooperneutral: 'moba-creature',
  cnpc_neutral_bug: 'moba-critter',
  cnpc_trooperboss: 'moba-giant',
  cnpc_barrackboss: 'moba-giant',
  cnpc_boss_tier2: 'walker',
  cnpc_boss_tier3: 'moba-patron',
  cnpc_boss_tier3core: 'moba-ancient',
  cnpc_basedefensesentry: 'moba-sentry',
  cnpc_shieldedsentry: 'moba-sentry',
  ccitadel_destroyable_building: 'moba-shrine',
  cnpc_midboss: 'moba-boss',
  cnpc_neutral_sinnerssacrifice: 'moba-vault',
  cnpc_familiarhelper: 'moba-critter',
  // Dota 2 (the units table's `class`): lane creeps (melee and ranged share a class: the name tells them apart),
  // siege, towers, barracks, the Ancient, shrines, Roshan, wards, couriers, neutrals.
  cdota_basenpc_creep_lane: 'moba-creep-melee',
  cdota_basenpc_creep_siege: 'moba-creep-siege',
  cdota_basenpc_creep_neutral: 'moba-creature',
  cdota_basenpc_tower: 'moba-tower',
  cdota_basenpc_barracks: 'moba-barracks',
  cdota_basenpc_fort: 'moba-ancient',
  cdota_basenpc_healer: 'moba-shrine',
  cdota_unit_roshan: 'moba-boss',
  cdota_npc_observer_ward: 'moba-ward',
  cdota_npc_observer_ward_truesight: 'moba-ward',
  cdota_unit_courier: 'moba-courier',
  // The map's fixtures: a Watcher (a lantern on a post that gives vision when taken: nearest the ward), the Wisdom
  // Shrine and the Lotus Pool (nearest the shrine). Thinkers, base blockers and announcers are no object.
  cdota_npc_lantern: 'moba-ward',
  cdota_basenpc_xp_fountain: 'moba-shrine',
  cdota_basenpc_lotuspool: 'moba-shrine',
  // The base's effigy buildings (the fillers, named good_filler_1.. on the map, and a player's effigy statue), the
  // shops, the hall of fame and a player's pet pig from the Monster Hunter event (Poogie).
  cdota_basenpc_effigy_statue: 'moba-effigy',
  cdota_basenpc_shop: 'moba-shop',
  cdota_basenpc_halloffame: 'moba-hall-of-fame',
  cdota_unit_poogie: 'moba-poogie',
};

const ALIASES: Record<string, string> = {};
for (const [cls, figure] of Object.entries(CLASSES)) ALIASES[`class:${cls}`] = figure;
// The map's own entities by name (not `npc_dota_`: `mobaFigure` does not read them).
Object.assign(ALIASES, { ent_dota_shop: 'moba-shop', ent_dota_halloffame: 'moba-hall-of-fame' });

export const MOBA: SpecSet = { figures: F, aliases: ALIASES };

/** Dota 2's unit names, most specific first. Heroes (`npc_dota_hero_*`) are aliases of their own figures (`dota.ts`); one not known here has none. */
const DOTA_NAMES: [RegExp, string][] = [
  [/^npc_dota_hero_/, ''],
  [/^npc_dota_creep_(goodguys|badguys)_(ranged|range)/, 'moba-creep-ranged'],
  [/^npc_dota_creep_(goodguys|badguys)_/, 'moba-creep-melee'],
  [/^npc_dota_(goodguys|badguys)_siege/, 'moba-creep-siege'],
  [/^npc_dota_(goodguys|badguys)_tower/, 'moba-tower'],
  [/^npc_dota_(goodguys|badguys)_(melee|range)_rax/, 'moba-barracks'],
  [/^npc_dota_(goodguys|badguys)_fort/, 'moba-ancient'],
  [/^npc_dota_(goodguys|badguys)_healers/, 'moba-shrine'],
  [/^npc_dota_(goodguys|badguys)_fillers/, 'moba-barracks'],
  [/^npc_dota_roshan/, 'moba-boss'],
  // The Tormentor: a stationary crystal on a plinth, nearest the shrine.
  [/^npc_dota_miniboss/, 'moba-shrine'],
  [/^npc_dota_courier/, 'moba-courier'],
  [/^npc_dota_watch_tower/, 'watch-tower'],
  [/^npc_dota_effigy_statue/, 'moba-effigy'],
  [/^npc_dota_poogie/, 'moba-poogie'],
  [/ward/, 'moba-ward'],
  // Jungle creatures and summoned beasts.
  [/^npc_dota_(neutral_|lone_druid_bear|furion_treant|.*_wolf|.*_spiderling|.*_familiar|.*_golem|.*_eidolon|.*_boar|.*_hawk|.*_brewmaster_)/, 'moba-creature'],
];

/** The figure for a Dota 2 unit name (`npc_dota_*`), '' for one without (a hero), null for no Dota name. */
export function mobaFigure(label: string): string | null {
  if (!label.startsWith('npc_dota_')) return null;
  for (const [re, figure] of DOTA_NAMES) if (re.test(label)) return figure;
  return null;
}
