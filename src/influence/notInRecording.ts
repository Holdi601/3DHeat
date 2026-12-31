/**
 * What a game's recordings do not hold of the things that make a shot or a spell better or worse, in words a player
 * knows: one list per game, from one place (the per-game table in docs/influences.md says the same). The shot card names
 * them under what it shows, so a missing line is never read as "nothing affected it".
 */

import type { Dataset } from '../state/types';
import { gameOf } from '../nearmiss/model';

/** Per game id: the topics left out, keys under `influence.missing.`. */
export const NOT_IN_RECORDING: Readonly<Record<string, readonly string[]>> = {
  wows: ['triggered', 'instructions', 'turrets'],
  warthunder: ['crewSkill', 'hurtSize', 'consumables'],
  cs2: ['hitSlow'],
  wot: ['whichCrew', 'gunDamage', 'stun', 'equipment', 'otherTanks'],
  dota: ['stacks'],
  deadlock: ['stacks', 'unnamed'],
  r6: ['flashedSlowed', 'buffsItems'],
  valorant: ['flashedSlowed', 'buffsItems'],
  lol: ['flashedSlowed', 'buffsItems'],
  readyornot: ['stamina', 'bleeding', 'recoilSway'],
  squad: ['suppression', 'playerStamina', 'recoilSway'],
  'arma-reforger': ['recoilSway', 'playerSuppression'],
  arma3: ['stance', 'stamina', 'suppression', 'wounds', 'rested'],
  dcs: ['partDamage', 'crewWounds'],
  il2: ['partDamage', 'crewWounds'],
};

const ALIASES: Readonly<Record<string, string>> = {
  worldofwarships: 'wows', wt: 'warthunder', 'war-thunder': 'warthunder', counterstrike2: 'cs2', worldoftanks: 'wot',
  dota2: 'dota', r6siege: 'r6', rainbowsixsiege: 'r6', leagueoflegends: 'lol', reforger: 'arma-reforger',
  armareforger: 'arma-reforger', tacview: 'dcs', dcsworld: 'dcs', il2sturmovik: 'il2',
};

/** The game a dataset is from, as a key of `NOT_IN_RECORDING`; null when not known. */
export function influenceGame(d: Pick<Dataset, 'axes' | 'attrs'> | null): string | null {
  if (!d) return null;
  const raw = String(d.axes?.game ?? '').trim().toLowerCase();
  const id = ALIASES[raw.replace(/[\s_]/g, '')] ?? ALIASES[raw.replace(/[\s_-]/g, '')] ?? raw;
  if (NOT_IN_RECORDING[id]) return id;
  const known = gameOf(d);
  return known && NOT_IN_RECORDING[known] ? known : null;
}

/** The `influence.missing.*` keys of what the dataset's game does not record; empty when the game is not known. */
export function notInRecording(d: Pick<Dataset, 'axes' | 'attrs'> | null): readonly string[] {
  const g = influenceGame(d);
  return g ? NOT_IN_RECORDING[g].map((k) => `influence.missing.${k}`) : [];
}
