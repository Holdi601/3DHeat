/**
 * Named figures beyond the starter set in `../catalog.ts`, by domain, and the
 * aliases that map names in data (a DCS unit type, a War Thunder vehicle id, a
 * Battlefield vehicle name, a Tacview Name) onto catalogue entries.
 *
 * Each file here adds one family of games' vehicles; this index only merges
 * them, so files can be added without touching the catalogue.
 */

import type { GroundSpec } from '../ground';
import type { FixedWingSpec, HeliSpec, MissileFigureSpec } from '../air';
import type { NavalSpec } from '../naval';
import type { FigureEntry } from '../catalog';
import { AIR_DEFENCE } from './air-defence';
import { GROUND_MODERN } from './ground-modern';
import { GROUND_WW2 } from './ground-ww2';
import { TANKS } from './tanks';
import { GENERIC } from './generic';
import { DCS_ALIASES } from './aliases-dcs';
import { BF_ALIASES } from './aliases-bf';
import { WT_ALIASES } from './aliases-wt';
import { IL2_ALIASES } from './aliases-il2';
import { WOWS_ALIASES } from './aliases-wows';
import { WOT_ALIASES } from './aliases-wot';
import { GHPC_ALIASES } from './aliases-ghpc';
import { MILSIM_ALIASES } from './aliases-milsim';
import { TACVIEW_ALIASES } from './aliases-tacview';
import { MUNITIONS } from './munitions';
import { PROPS } from './props';
import { HELIS } from './helis';
import { AIRCRAFT } from './aircraft';
import { SHIPS } from './ships';
import { JET_VARIANTS } from './jet-variants';
import { JET_VARIANTS_WORLD } from './jet-variants-world';
import { JET_ATTACK } from './jet-attack';
import { AIR_EXTRA } from './air-extra';
import { HELI_VARIANTS } from './heli-variants';
import { ARMOUR_MODERN } from './armour-modern';
import { ARMOUR_WW2 } from './armour-ww2';
import { PROP_VARIANTS } from './prop-variants';
import { SHIP_CLASSES } from './ship-classes';
import { TACTICAL } from './tactical';
import { DEADLOCK } from './deadlock';
import { MOBA } from './moba';
import { DOTA } from './dota';
import { RTS } from './rts';
import { WOT_BUILT } from './wot-built';
import { swingStates } from './swing';
import { groundReach } from './ground-reach';

export type Named<T> = Record<string, T & { cls: string }>;

export interface SpecSet {
  ground?: Named<GroundSpec>;
  air?: Named<FixedWingSpec>;
  heli?: Named<HeliSpec>;
  missile?: Named<MissileFigureSpec>;
  naval?: Named<NavalSpec>;
  /** Figures with a builder of their own (riders, walkers, airships, emplacements). */
  figures?: Record<string, FigureEntry>;
  /** Lower-case name as it appears in data -> catalogue name. */
  aliases?: Record<string, string>;
}

/** Every spec set, in order; a later set's entry replaces an earlier one of the same name. */
export const SPEC_SETS: SpecSet[] = [GENERIC, AIR_DEFENCE, GROUND_MODERN, GROUND_WW2, TANKS, WOT_BUILT, PROPS, HELIS, AIRCRAFT, SHIPS, JET_VARIANTS, JET_VARIANTS_WORLD, JET_ATTACK, HELI_VARIANTS, ARMOUR_MODERN, ARMOUR_WW2, PROP_VARIANTS, AIR_EXTRA, SHIP_CLASSES, MUNITIONS, GHPC_ALIASES, DCS_ALIASES, BF_ALIASES, WT_ALIASES, IL2_ALIASES, WOWS_ALIASES, WOT_ALIASES, MILSIM_ALIASES, TACVIEW_ALIASES, TACTICAL, DEADLOCK, MOBA, DOTA, RTS];
// Swing wings at their sweeps, from the figures as the sets above leave them.
SPEC_SETS.push(swingStates(SPEC_SETS));
// Gun armed ground figures ended at their published length with the gun forward.
SPEC_SETS.push(groundReach(SPEC_SETS));
