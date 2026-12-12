/**
 * Deadlock's heroes (`../deadlockHeroes.ts`), each as their own figure under
 * the name the converter writes in its `figure` column (`deadlock-<hero>`).
 * The aliases map the game's code names (`hero_atlas`) to them; a hero's
 * plain name is not an alias, as some are also vehicles' names (Abrams).
 */

import type { FigureEntry } from '../catalog';
import type { SpecSet } from './index';
import { buildHero, HEROES, heroFigureName } from '../deadlockHeroes';

const F: Record<string, FigureEntry> = {};
for (const [name, look] of Object.entries(HEROES)) F[heroFigureName(name)] = { domain: 'person', cls: 'hero', build: () => buildHero(look) };

/** The game's code names, as its files and the converter's match document have them. */
export const HERO_CODES: Record<string, string> = {
  hero_atlas: 'Abrams', hero_fencer: 'Apollo', hero_bebop: 'Bebop', hero_punkgoat: 'Billy', hero_nano: 'Calico',
  hero_unicorn: 'Celeste', hero_deadpack: 'Deadman Danny', hero_drifter: 'Drifter', hero_dynamo: 'Dynamo',
  hero_orion: 'Grey Talon', hero_necro: 'Graves', hero_haze: 'Haze', hero_astro: 'Holliday', hero_inferno: 'Infernus',
  hero_tengu: 'Ivy', hero_kelvin: 'Kelvin', hero_ghost: 'Lady Geist', hero_lash: 'Lash', hero_forge: 'McGinnis',
  hero_vampirebat: 'Mina', hero_mirage: 'Mirage', hero_krill: 'Mo & Krill', hero_nurse: 'Nurse Harrow',
  hero_bookworm: 'Paige', hero_chrono: 'Paradox', hero_synth: 'Pocket', hero_ratking: 'Rat King', hero_familiar: 'Rem',
  hero_gigawatt: 'Seven', hero_shiv: 'Shiv', hero_werewolf: 'Silver', hero_magician: 'Sinclair',
  hero_chessmaster: 'Solomon', hero_doorman: 'The Doorman', hero_priest: 'Venator', hero_frank: 'Victor',
  hero_hornet: 'Vindicta', hero_viscous: 'Viscous', hero_viper: 'Vyper', hero_warden: 'Warden', hero_wraith: 'Wraith',
  hero_yamato: 'Yamato',
};

const ALIASES: Record<string, string> = {};
for (const [code, name] of Object.entries(HERO_CODES)) ALIASES[code] = heroFigureName(name);

export const DEADLOCK: SpecSet = { figures: F, aliases: ALIASES };
