/**
 * Dota 2's heroes (`../dotaHeroes.ts`), each as their own figure
 * (`dota-<code>`). Two ways in: the units table's names (`npc_dota_hero_axe`,
 * an exact alias), and the hero table's `hero` column, which holds the name as
 * people say it ("Crystal Maiden", "Shadow Fiend"): those are `hero:` aliases,
 * looked up for a column named `hero` only (`heroColumnName` in `../match.ts`),
 * as plain names such as "Viper", "Phoenix" or "Tiny" are other things in
 * other games.
 */

import type { FigureEntry } from '../catalog';
import type { SpecSet } from './index';
import { buildDotaHero, DOTA_HEROES, dotaFigureName } from '../dotaHeroes';

const F: Record<string, FigureEntry> = {};
const ALIASES: Record<string, string> = {};

/** Names the game used before, or that its tools still write, besides the code name and the name people say. */
const FORMER: Record<string, string[]> = {
  obsidian_destroyer: ['outworld devourer'],
  windrunner: ['windrunner'],
  necrolyte: ['necrolyte'],
  skeleton_king: ['skeleton king'],
  centaur: ['centaur'],
  treant: ['treant'],
  abyssal_underlord: ['abyssal underlord'],
  doom_bringer: ['doom bringer'],
  wisp: ['wisp'],
  furion: ['furion', 'natures prophet'],
  rattletrap: ['rattletrap'],
  shredder: ['shredder'],
  magnataur: ['magnataur'],
  zuus: ['zuus'],
  nevermore: ['nevermore'],
  queenofpain: ['queenofpain'],
  vengefulspirit: ['vengefulspirit'],
  antimage: ['antimage', 'anti mage'],
};

for (const h of DOTA_HEROES) {
  const name = dotaFigureName(h.code);
  F[name] = { domain: 'person', cls: 'hero', build: () => buildDotaHero(h) };
  ALIASES[`npc_dota_hero_${h.code}`] = name;
  for (const n of [h.name, h.code.replace(/_/g, ' '), ...(FORMER[h.code] ?? [])]) ALIASES[`hero:${n.toLowerCase()}`] = name;
}

export const DOTA: SpecSet = { figures: F, aliases: ALIASES };
