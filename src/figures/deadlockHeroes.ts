/**
 * Deadlock's heroes, each as a figure of their own: a person (`infantry.ts`)
 * in that hero's clothes and build, with what tells them apart from above and
 * from three-quarters at replay distance - the headgear, what they carry on
 * the back, what is in their hands - and three that are no person at all: a
 * slime (Viscous), a rider on a burrowing beast (Mo & Krill) and a robot on a
 * wheel (Bebop). The team shows as a ring on the ground and bands on the
 * arms in the team's colour.
 *
 * Own simplified designs after the heroes' public descriptions and names
 * (their silhouettes: a coat, a hat, wings, a blade), not after any game file
 * or model. Heights are true size: the converter's tables are in inches and
 * say so (`entity.size` 32 = 40 units a metre).
 */

import { finish, into, newKit, PAINT, type Kit, type Template } from './kit';
import { blob, block, ring, tube } from './parts';
import { personInto, type Kitbag, type PersonAnchors } from './infantry';
import type { Rgb } from '../race/geometry';

export type HeroBody = 'person' | 'slime' | 'rider' | 'wheel';
export type HeroHead =
  | 'fedora' | 'top-hat' | 'cowboy' | 'wide-hat' | 'witch' | 'bowler' | 'cap' | 'bellhop' | 'nurse' | 'helmet' | 'hood'
  | 'turban' | 'crown' | 'bald' | 'hair' | 'bun' | 'pony' | 'mohawk' | 'flame' | 'horns' | 'ears' | 'horn' | 'flat'
  // Dota 2's heroes (`dotaHeroes.ts`) besides.
  | 'antlers' | 'tiki' | 'dome' | 'tricorn' | 'rock' | 'beak' | 'snakes' | 'headdress' | 'veil' | 'tusks' | 'big-horns'
  | 'plume' | 'two-heads';
export type HeroBack =
  | 'wings' | 'bat-wings' | 'cape' | 'coat' | 'turret' | 'tank' | 'quiver' | 'books' | 'tail' | 'cage' | 'crate'
  | 'banner' | 'quills' | 'goblin' | 'ring' | 'barrel' | 'blades';
export type HeroHand =
  | 'whip' | 'katana' | 'rapier' | 'bow' | 'cards' | 'cleaver' | 'claws' | 'staff' | 'lasso' | 'big-gun' | 'syringe'
  | 'suitcase' | 'shield' | 'glow' | 'scythe' | 'chain'
  | 'hook' | 'axe' | 'twin-axes' | 'spear' | 'hammer' | 'greatsword' | 'twin-blades' | 'mace' | 'anchor' | 'brush'
  | 'orbs' | 'revolvers' | 'glaive' | 'crossbow' | 'spade' | 'lantern' | 'fists' | 'club';

export interface HeroLook {
  /** Jacket and sleeves, trousers, gear - after the hero's default public look. */
  wear: [Rgb, Rgb, Rgb];
  /** Standing height, metres. */
  height: number;
  /** How broad: 1 as built. */
  bulk: number;
  head: HeroHead;
  back?: HeroBack;
  hand?: HeroHand;
  carry: Kitbag;
  body?: HeroBody;
  /** Hair, hat or glow colour. */
  tint: Rgb;
  /** The hero's own colour: shoulder pads, the light of what they carry. */
  accent: Rgb;
  face?: 'goggles' | 'mask' | 'glasses' | 'beard';
}

const BLK: Rgb = [0.1, 0.1, 0.11];
const CHAR: Rgb = [0.22, 0.23, 0.24];
const GRY: Rgb = [0.45, 0.46, 0.48];
const LGRY: Rgb = [0.7, 0.71, 0.72];
const WHT: Rgb = [0.9, 0.9, 0.88];
const NAVY: Rgb = [0.13, 0.18, 0.34];
const BLUE: Rgb = [0.2, 0.38, 0.72];
const ICE: Rgb = [0.6, 0.85, 1.0];
const TEAL: Rgb = [0.1, 0.55, 0.55];
const GRN: Rgb = [0.18, 0.42, 0.22];
const SLIME: Rgb = [0.35, 0.85, 0.3];
const OLV: Rgb = [0.36, 0.4, 0.22];
const KHK: Rgb = [0.6, 0.53, 0.36];
const TAN: Rgb = [0.72, 0.6, 0.42];
const BRN: Rgb = [0.4, 0.27, 0.15];
const DBRN: Rgb = [0.25, 0.17, 0.1];
const RED: Rgb = [0.72, 0.14, 0.12];
const MAROON: Rgb = [0.42, 0.1, 0.14];
const ORNG: Rgb = [0.92, 0.45, 0.1];
const FIRE: Rgb = [1.0, 0.55, 0.12];
const YEL: Rgb = [0.92, 0.8, 0.18];
const GOLD: Rgb = [0.85, 0.66, 0.2];
const PURP: Rgb = [0.4, 0.2, 0.58];
const PINK: Rgb = [0.92, 0.45, 0.7];
const VIOLET: Rgb = [0.6, 0.35, 0.95];
const STONE: Rgb = [0.55, 0.56, 0.6];
const BLOOD: Rgb = [0.6, 0.05, 0.08];
const ELECTRIC: Rgb = [0.55, 0.8, 1.0];
const GLOW: Rgb = [0.35, 1.0, 0.45];
const BLONDE: Rgb = [0.8, 0.65, 0.38];
const DARKHAIR: Rgb = [0.08, 0.07, 0.07];
const RAT: Rgb = [0.42, 0.38, 0.34];
const FUR: Rgb = [0.55, 0.55, 0.58];
const BONE: Rgb = [0.88, 0.84, 0.72];

/**
 * Every playable hero by the name the converter writes (`hero` column),
 * with the build and look its figure is made of.
 */
export const HEROES: Record<string, HeroLook> = {
  Abrams: { wear: [BRN, CHAR, DBRN], height: 2.0, bulk: 1.35, head: 'fedora', back: 'coat', carry: 'shotgun', tint: DBRN, accent: ORNG },
  Apollo: { wear: [WHT, NAVY, GOLD], height: 1.85, bulk: 0.9, head: 'hair', hand: 'rapier', back: 'cape', carry: 'none', tint: BLONDE, accent: GOLD },
  Bebop: { wear: [ORNG, CHAR, GRY], height: 2.2, bulk: 1.3, head: 'helmet', hand: 'big-gun', carry: 'none', body: 'wheel', tint: GRY, accent: ORNG },
  Billy: { wear: [CHAR, BLK, RED], height: 1.9, bulk: 1.1, head: 'horns', hand: 'chain', carry: 'none', tint: WHT, accent: RED },
  Calico: { wear: [CHAR, GRY, ORNG], height: 1.7, bulk: 0.85, head: 'ears', hand: 'claws', back: 'tail', carry: 'none', tint: ORNG, accent: ORNG },
  Celeste: { wear: [WHT, LGRY, PINK], height: 1.75, bulk: 0.85, head: 'horn', hand: 'glow', back: 'cape', carry: 'pistol', tint: PINK, accent: PINK },
  'Deadman Danny': { wear: [GRN, DBRN, GRY], height: 1.85, bulk: 1.0, head: 'bald', back: 'crate', carry: 'shotgun', tint: SLIME, accent: SLIME, face: 'mask' },
  Drifter: { wear: [DBRN, CHAR, GRY], height: 1.9, bulk: 1.0, head: 'hood', back: 'coat', hand: 'claws', carry: 'none', tint: CHAR, accent: RED },
  Dynamo: { wear: [BRN, KHK, GOLD], height: 1.95, bulk: 1.35, head: 'bald', back: 'tank', hand: 'big-gun', carry: 'none', tint: KHK, accent: VIOLET, face: 'goggles' },
  'Grey Talon': { wear: [GRY, DBRN, BRN], height: 1.9, bulk: 1.0, head: 'hood', back: 'quiver', hand: 'bow', carry: 'none', tint: FUR, accent: ICE },
  Graves: { wear: [BLK, CHAR, GRN], height: 1.85, bulk: 0.9, head: 'hood', hand: 'staff', back: 'cape', carry: 'none', tint: BLK, accent: GLOW },
  Haze: { wear: [CHAR, BLK, PURP], height: 1.7, bulk: 0.85, head: 'hood', carry: 'smg', tint: CHAR, accent: VIOLET, face: 'mask' },
  Holliday: { wear: [TAN, BLUE, BRN], height: 1.75, bulk: 0.9, head: 'cowboy', hand: 'lasso', carry: 'pistol', tint: BRN, accent: ORNG },
  Infernus: { wear: [BLK, CHAR, ORNG], height: 1.9, bulk: 1.0, head: 'flame', carry: 'smg', tint: FIRE, accent: FIRE },
  Ivy: { wear: [STONE, GRN, STONE], height: 1.6, bulk: 0.9, head: 'hair', back: 'wings', carry: 'smg', tint: GRN, accent: GLOW },
  Kelvin: { wear: [NAVY, GRY, ICE], height: 2.0, bulk: 1.35, head: 'bald', back: 'tank', carry: 'rifle', tint: WHT, accent: ICE, face: 'beard' },
  'Lady Geist': { wear: [MAROON, BLK, BLOOD], height: 1.75, bulk: 0.85, head: 'bun', back: 'cape', hand: 'glow', carry: 'pistol', tint: DARKHAIR, accent: BLOOD },
  Lash: { wear: [MAROON, CHAR, BRN], height: 1.95, bulk: 1.2, head: 'bald', hand: 'whip', carry: 'pistol', tint: TAN, accent: ORNG },
  McGinnis: { wear: [OLV, KHK, BRN], height: 1.7, bulk: 1.0, head: 'pony', back: 'turret', carry: 'rifle', tint: RED, accent: YEL, face: 'goggles' },
  Mina: { wear: [BLK, MAROON, RED], height: 1.75, bulk: 0.85, head: 'hair', back: 'bat-wings', carry: 'pistol', tint: DARKHAIR, accent: RED },
  Mirage: { wear: [TEAL, TAN, GOLD], height: 1.85, bulk: 1.0, head: 'turban', hand: 'glow', carry: 'pistol', tint: GOLD, accent: TEAL },
  'Mo & Krill': { wear: [BRN, DBRN, TAN], height: 1.6, bulk: 1.0, head: 'cap', carry: 'shotgun', body: 'rider', tint: BRN, accent: TAN },
  'Nurse Harrow': { wear: [WHT, WHT, RED], height: 1.75, bulk: 0.9, head: 'nurse', hand: 'syringe', carry: 'pistol', tint: WHT, accent: RED },
  Paige: { wear: [BLUE, KHK, BRN], height: 1.6, bulk: 0.85, head: 'hair', back: 'books', carry: 'pistol', tint: BRN, accent: YEL, face: 'glasses' },
  Paradox: { wear: [BLUE, BLK, GOLD], height: 1.75, bulk: 0.9, head: 'bun', back: 'coat', carry: 'rifle', tint: DARKHAIR, accent: YEL },
  Pocket: { wear: [PURP, CHAR, BRN], height: 1.4, bulk: 0.8, head: 'hood', back: 'cape', hand: 'suitcase', carry: 'shotgun', tint: PURP, accent: YEL },
  'Rat King': { wear: [DBRN, RAT, GOLD], height: 1.6, bulk: 1.0, head: 'crown', back: 'cape', carry: 'smg', tint: GOLD, accent: GOLD },
  Rem: { wear: [PURP, BLK, VIOLET], height: 1.3, bulk: 0.85, head: 'ears', back: 'tail', hand: 'glow', carry: 'none', tint: VIOLET, accent: VIOLET },
  Seven: { wear: [NAVY, BLK, ELECTRIC], height: 2.0, bulk: 1.05, head: 'top-hat', back: 'coat', hand: 'glow', carry: 'pistol', tint: BLK, accent: ELECTRIC },
  Shiv: { wear: [RED, CHAR, GRY], height: 1.85, bulk: 1.0, head: 'mohawk', hand: 'cleaver', carry: 'shotgun', tint: RED, accent: RED, face: 'mask' },
  Silver: { wear: [GRY, CHAR, LGRY], height: 2.0, bulk: 1.2, head: 'ears', hand: 'claws', carry: 'none', tint: FUR, accent: LGRY },
  Sinclair: { wear: [BLK, BLK, RED], height: 1.85, bulk: 0.9, head: 'top-hat', back: 'cape', hand: 'cards', carry: 'pistol', tint: BLK, accent: RED },
  Solomon: { wear: [WHT, BLK, GOLD], height: 1.85, bulk: 1.0, head: 'crown', back: 'cape', hand: 'staff', carry: 'none', tint: GOLD, accent: WHT },
  'The Doorman': { wear: [MAROON, BLK, GOLD], height: 2.1, bulk: 0.85, head: 'bellhop', hand: 'suitcase', carry: 'pistol', tint: MAROON, accent: GOLD },
  Venator: { wear: [BLK, CHAR, WHT], height: 1.9, bulk: 1.0, head: 'wide-hat', back: 'coat', carry: 'sniper', tint: BLK, accent: WHT },
  Victor: { wear: [GRN, CHAR, GRY], height: 2.15, bulk: 1.4, head: 'flat', hand: 'glow', carry: 'none', tint: DARKHAIR, accent: ELECTRIC },
  Vindicta: { wear: [BLK, CHAR, PURP], height: 1.75, bulk: 0.85, head: 'witch', back: 'wings', carry: 'sniper', tint: BLK, accent: VIOLET },
  Viscous: { wear: [SLIME, SLIME, GRN], height: 1.6, bulk: 1.0, head: 'bowler', carry: 'none', body: 'slime', tint: BLK, accent: SLIME },
  Vyper: { wear: [GRN, BLK, TEAL], height: 1.75, bulk: 0.85, head: 'hood', back: 'tail', carry: 'pistol', tint: GRN, accent: TEAL },
  Warden: { wear: [NAVY, NAVY, GRY], height: 2.0, bulk: 1.3, head: 'cap', hand: 'shield', back: 'cage', carry: 'none', tint: NAVY, accent: YEL },
  Wraith: { wear: [PURP, BLK, VIOLET], height: 1.75, bulk: 0.85, head: 'fedora', back: 'coat', hand: 'cards', carry: 'smg', tint: BLK, accent: VIOLET },
  Yamato: { wear: [WHT, BLK, RED], height: 1.55, bulk: 0.85, head: 'pony', hand: 'katana', carry: 'pistol', tint: DARKHAIR, accent: ORNG },
};

/** A hero's figure-name part, as the converter writes it: `Mo & Krill` -> `mo-krill`, `The Doorman` -> `the-doorman`. */
export function heroSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** A hero's figure name: `deadlock-<slug>` (the converter's `figure` column). */
export function heroFigureName(name: string): string {
  return `deadlock-${heroSlug(name)}`;
}

type V3 = [number, number, number];
const WHITE_SHADE: Rgb = [0.95, 0.95, 0.95];

/** Builds a hero's figure, standing, with the team's ring under it. */
export function buildHero(look: HeroLook, groundRing = true): Template {
  const k = newKit();
  const s = look.height / 1.8;
  if (look.body === 'slime') slime(k, look);
  else if (look.body === 'rider') rider(k, look);
  else if (look.body === 'wheel') wheelBot(k, look);
  else {
    const a = personInto(k, {
      carry: look.carry,
      stance: 'stand',
      height: look.height,
      bulk: look.bulk,
      helmet: false,
      pack: false,
      vest: false,
      outfit: { top: look.wear[0], bottom: look.wear[1], gear: look.wear[2] },
    });
    dress(k, a, look);
    into(k, -1);
  }
  if (groundRing) {
    // The team: a ring on the ground in its colour, as wide as the figure's reach.
    const r = 0.55 * s * Math.max(1, look.bulk);
    ring(k.team, k.fr, 0, 0, 0.015, r, WHITE_SHADE, 1, 28, 0.82 * r);
  }
  return finish(k, 'ground');
}

/** What makes a person a hero: bands in the team's colour, shoulders, head, back and hands. */
export function dress(k: Kit, a: PersonAnchors, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const s = a.s;
  const b = a.bulk;
  const sh = a.shoulder;
  const [hx, hy, hz] = a.head;
  const h = (f: number, side: number, up: number): V3 => [hx + f * s, hy + side * s, hz + up * s];

  // The team's colour on both upper arms and across the chest: the side shows on the body too.
  for (const o of [-1, 1]) block(k.team, fr, [0.03 * s, o * 0.255 * b * s, sh - 0.1 * s], 0.14 * s, 0.12 * s, 0.09 * s, WHITE_SHADE);
  block(k.team, fr, [0.135 * b * s, 0, a.chest - 0.14 * s], 0.02 * s, 0.38 * b * s, 0.06 * s, WHITE_SHADE);
  // Shoulder pads in the hero's colour: what shows from straight above besides the head and the back.
  for (const o of [-1, 1]) block(F, fr, [0, o * 0.24 * b * s, sh + 0.05 * s], 0.17 * b * s, 0.15 * b * s, 0.06 * s, look.accent);

  head(k, h, s, look);
  if (look.face) face(k, h, s, look);
  if (look.back) back(k, a, look);
  if (look.hand) hand(k, a, look);
}

function head(k: Kit, h: (f: number, side: number, up: number) => V3, s: number, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const c = look.tint;
  switch (look.head) {
    case 'fedora':
      blob(F, fr, h(-0.01, 0, 0.11), [0.12 * s, 0.115 * s, 0.07 * s], c);
      tube(F, fr, h(-0.01, 0, 0.065), h(-0.01, 0, 0.08), 0.21 * s, 0.21 * s, c, 14);
      break;
    case 'top-hat':
      tube(F, fr, h(-0.01, 0, 0.07), h(-0.01, 0, 0.36), 0.11 * s, 0.12 * s, c, 12);
      tube(F, fr, h(-0.01, 0, 0.065), h(-0.01, 0, 0.08), 0.19 * s, 0.19 * s, c, 14);
      block(F, fr, h(-0.01, 0, 0.12), 0.235 * s, 0.235 * s, 0.03 * s, look.accent);
      break;
    case 'cowboy':
      blob(F, fr, h(-0.01, 0, 0.12), [0.12 * s, 0.11 * s, 0.08 * s], c);
      tube(F, fr, h(-0.01, 0, 0.065), h(-0.01, 0, 0.08), 0.28 * s, 0.28 * s, c, 16);
      for (const o of [-1, 1]) block(F, fr, h(-0.01, o * 0.25, 0.1), 0.3 * s, 0.06 * s, 0.05 * s, c);
      break;
    case 'wide-hat':
      tube(F, fr, h(-0.01, 0, 0.07), h(-0.01, 0, 0.2), 0.12 * s, 0.13 * s, c, 12);
      tube(F, fr, h(-0.01, 0, 0.065), h(-0.01, 0, 0.08), 0.34 * s, 0.34 * s, c, 16);
      break;
    case 'witch':
      tube(F, fr, h(-0.01, 0, 0.065), h(-0.01, 0, 0.08), 0.26 * s, 0.26 * s, c, 16);
      tube(F, fr, h(-0.01, 0, 0.08), h(-0.12, 0, 0.5), 0.13 * s, 0.01 * s, c, 10);
      break;
    case 'bowler':
      // Viscous's: on a slime the head anchors are the top of the body.
      blob(F, fr, h(0, 0, 0.06), [0.13 * s, 0.13 * s, 0.09 * s], c);
      tube(F, fr, h(0, 0, 0.0), h(0, 0, 0.02), 0.19 * s, 0.19 * s, c, 14);
      break;
    case 'cap':
      blob(F, fr, h(-0.01, 0, 0.07), [0.125 * s, 0.12 * s, 0.07 * s], c);
      block(F, fr, h(0.15, 0, 0.06), 0.16 * s, 0.22 * s, 0.02 * s, c);
      block(F, fr, h(0.11, 0, 0.1), 0.02 * s, 0.06 * s, 0.05 * s, look.accent);
      break;
    case 'bellhop':
      tube(F, fr, h(-0.01, 0, 0.07), h(-0.01, 0, 0.2), 0.1 * s, 0.1 * s, c, 12);
      tube(F, fr, h(-0.01, 0, 0.19), h(-0.01, 0, 0.21), 0.1 * s, 0.1 * s, look.accent, 12);
      break;
    case 'nurse':
      blob(F, fr, h(-0.02, 0, 0.04), [0.115 * s, 0.107 * s, 0.1 * s], DARKHAIR);
      block(F, fr, h(0.02, 0, 0.14), 0.12 * s, 0.2 * s, 0.07 * s, c);
      block(F, fr, h(0.085, 0, 0.14), 0.01 * s, 0.06 * s, 0.02 * s, look.accent);
      block(F, fr, h(0.085, 0, 0.14), 0.01 * s, 0.02 * s, 0.06 * s, look.accent);
      break;
    case 'helmet':
      block(F, fr, h(0, 0, 0.02), 0.26 * s, 0.26 * s, 0.24 * s, c);
      block(F, fr, h(0.13, 0, 0.03), 0.02 * s, 0.18 * s, 0.05 * s, look.accent);
      break;
    case 'hood':
      blob(F, fr, h(-0.03, 0, 0.03), [0.17 * s, 0.16 * s, 0.17 * s], c);
      block(F, fr, h(-0.12, 0, -0.16), 0.12 * s, 0.4 * s, 0.18 * s, c);
      blob(F, fr, h(-0.04, 0, 0.12), [0.06 * s, 0.06 * s, 0.08 * s], c);
      break;
    case 'turban':
      blob(F, fr, h(-0.01, 0, 0.1), [0.16 * s, 0.15 * s, 0.11 * s], c);
      blob(F, fr, h(0.1, 0, 0.12), [0.03 * s, 0.03 * s, 0.03 * s], look.accent);
      break;
    case 'crown':
      blob(F, fr, h(-0.02, 0, 0.03), [0.115 * s, 0.107 * s, 0.1 * s], DARKHAIR);
      tube(F, fr, h(-0.01, 0, 0.09), h(-0.01, 0, 0.19), 0.12 * s, 0.13 * s, c, 10);
      for (let i = 0; i < 5; i++) {
        const t = (i / 5) * Math.PI * 2;
        tube(F, fr, h(-0.01 + Math.cos(t) * 0.12, Math.sin(t) * 0.12, 0.19), h(-0.01 + Math.cos(t) * 0.12, Math.sin(t) * 0.12, 0.26), 0.025 * s, 0.005 * s, c, 4);
      }
      break;
    case 'bald':
      blob(F, fr, h(-0.02, 0, 0.02), [0.113 * s, 0.104 * s, 0.112 * s], PAINT.skin);
      break;
    case 'hair':
    case 'bun':
    case 'pony':
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], c);
      if (look.head === 'bun') blob(F, fr, h(-0.04, 0, 0.17), [0.065 * s, 0.065 * s, 0.065 * s], c);
      if (look.head === 'pony') tube(F, fr, h(-0.1, 0, 0.08), h(-0.24, 0, -0.2), 0.045 * s, 0.02 * s, c, 6);
      break;
    case 'mohawk':
      blob(F, fr, h(-0.02, 0, 0.02), [0.113 * s, 0.104 * s, 0.112 * s], PAINT.skin);
      block(F, fr, h(-0.03, 0, 0.14), 0.24 * s, 0.04 * s, 0.12 * s, c);
      break;
    case 'flame':
      // A head of fire: tongues rising from it.
      blob(F, fr, h(-0.01, 0, 0.02), [0.12 * s, 0.11 * s, 0.12 * s], [0.25, 0.08, 0.04]);
      for (const [f, o, u, r] of [[0, 0, 0.3, 0.09], [-0.05, -0.07, 0.22, 0.07], [-0.05, 0.07, 0.22, 0.07], [-0.1, 0, 0.18, 0.07]] as const)
        tube(F, fr, h(f, o, 0.06), h(f - 0.04, o, u), r * s, 0.01 * s, c, 6);
      break;
    case 'horns':
      blob(F, fr, h(-0.02, 0, 0.04), [0.115 * s, 0.107 * s, 0.1 * s], DARKHAIR);
      for (const o of [-1, 1]) {
        tube(F, fr, h(0, o * 0.07, 0.1), h(-0.06, o * 0.17, 0.2), 0.035 * s, 0.025 * s, c, 6);
        tube(F, fr, h(-0.06, o * 0.17, 0.2), h(-0.16, o * 0.2, 0.14), 0.025 * s, 0.008 * s, c, 6);
      }
      break;
    case 'ears':
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], c);
      for (const o of [-1, 1]) tube(F, fr, h(-0.02, o * 0.07, 0.1), h(-0.03, o * 0.1, 0.24), 0.045 * s, 0.006 * s, c, 4);
      break;
    case 'horn':
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], WHT);
      tube(F, fr, h(0.06, 0, 0.1), h(0.12, 0, 0.3), 0.03 * s, 0.004 * s, c, 6);
      break;
    case 'flat':
      // A flat-topped head with bolts at the neck.
      block(F, fr, h(-0.01, 0, 0.03), 0.22 * s, 0.22 * s, 0.24 * s, [0.5, 0.62, 0.45]);
      block(F, fr, h(-0.01, 0, 0.16), 0.23 * s, 0.23 * s, 0.03 * s, c);
      for (const o of [-1, 1]) tube(F, fr, h(0, o * 0.11, -0.08), h(0, o * 0.17, -0.08), 0.02 * s, 0.02 * s, PAINT.metal, 6);
      break;
    case 'antlers':
      // Branching antlers rising wide from the brow.
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], DARKHAIR);
      for (const o of [-1, 1]) {
        tube(F, fr, h(-0.02, o * 0.07, 0.1), h(-0.06, o * 0.32, 0.44), 0.028 * s, 0.015 * s, c, 5);
        tube(F, fr, h(-0.04, o * 0.17, 0.24), h(0.08, o * 0.3, 0.4), 0.018 * s, 0.008 * s, c, 4);
        tube(F, fr, h(-0.05, o * 0.25, 0.34), h(-0.2, o * 0.4, 0.5), 0.016 * s, 0.006 * s, c, 4);
      }
      break;
    case 'tiki':
      // A tall carved mask over the face, an eye slit in the hero's colour.
      blob(F, fr, h(-0.02, 0, 0.02), [0.113 * s, 0.104 * s, 0.112 * s], PAINT.skin);
      block(F, fr, h(0.12, 0, 0.08), 0.06 * s, 0.32 * s, 0.5 * s, c);
      block(F, fr, h(0.155, 0, 0.12), 0.01 * s, 0.22 * s, 0.05 * s, look.accent);
      break;
    case 'dome':
      // A big bare cranium.
      blob(F, fr, h(-0.05, 0, 0.1), [0.19 * s, 0.17 * s, 0.23 * s], c);
      break;
    case 'tricorn':
      blob(F, fr, h(-0.01, 0, 0.11), [0.12 * s, 0.11 * s, 0.07 * s], c);
      for (let i = 0; i < 3; i++) {
        const t = (i / 3) * Math.PI * 2;
        tube(F, fr, h(-0.01, 0, 0.08), h(-0.01 + Math.cos(t) * 0.25, Math.sin(t) * 0.25, 0.12), 0.1 * s, 0.03 * s, c, 6);
      }
      break;
    case 'rock':
      block(F, fr, h(-0.01, 0, 0.05), 0.3 * s, 0.32 * s, 0.3 * s, c);
      break;
    case 'beak':
      blob(F, fr, h(-0.02, 0, 0.04), [0.13 * s, 0.12 * s, 0.12 * s], c);
      tube(F, fr, h(0.1, 0, 0.02), h(0.34, 0, -0.05), 0.06 * s, 0.005 * s, look.accent, 6);
      break;
    case 'snakes':
      // A head of snakes standing out all round.
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], c);
      for (let i = 0; i < 7; i++) {
        const t = (i / 7) * Math.PI * 2 + 0.4;
        tube(F, fr, h(-0.02 + Math.cos(t) * 0.08, Math.sin(t) * 0.08, 0.08), h(-0.04 + Math.cos(t) * 0.28, Math.sin(t) * 0.28, 0.22), 0.03 * s, 0.01 * s, c, 4);
      }
      break;
    case 'headdress':
      // A fan of feathers behind the head.
      blob(F, fr, h(-0.02, 0, 0.04), [0.118 * s, 0.11 * s, 0.105 * s], DARKHAIR);
      for (let i = 0; i < 7; i++) {
        const t = ((i - 3) / 3) * 1.1;
        tube(F, fr, h(-0.06, 0, 0.08), h(-0.12, Math.sin(t) * 0.42, 0.08 + Math.cos(t) * 0.42), 0.035 * s, 0.015 * s, i % 2 ? c : look.accent, 4);
      }
      break;
    case 'veil':
      // A tall pointed hood with a drape behind.
      blob(F, fr, h(-0.02, 0, 0.03), [0.15 * s, 0.14 * s, 0.15 * s], c);
      tube(F, fr, h(-0.03, 0, 0.1), h(-0.1, 0, 0.44), 0.12 * s, 0.01 * s, c, 10);
      block(F, fr, h(-0.12, 0, -0.18), 0.1 * s, 0.36 * s, 0.3 * s, c);
      break;
    case 'tusks':
      blob(F, fr, h(-0.02, 0, 0.03), [0.13 * s, 0.12 * s, 0.12 * s], c);
      for (const o of [-1, 1]) tube(F, fr, h(0.09, o * 0.05, -0.04), h(0.17, o * 0.08, -0.28), 0.026 * s, 0.008 * s, BONE, 5);
      break;
    case 'big-horns':
      // Great horns out to the sides and up, as wide as the shoulders.
      blob(F, fr, h(-0.02, 0, 0.03), [0.13 * s, 0.12 * s, 0.12 * s], c);
      for (const o of [-1, 1]) {
        tube(F, fr, h(0, o * 0.1, 0.08), h(0.02, o * 0.4, 0.16), 0.055 * s, 0.035 * s, BONE, 6);
        tube(F, fr, h(0.02, o * 0.4, 0.16), h(0.12, o * 0.48, 0.44), 0.035 * s, 0.008 * s, BONE, 6);
      }
      break;
    case 'plume':
      // A helmet with a crest from brow to nape.
      blob(F, fr, h(-0.01, 0, 0.05), [0.14 * s, 0.13 * s, 0.12 * s], c);
      block(F, fr, h(-0.04, 0, 0.2), 0.38 * s, 0.04 * s, 0.15 * s, look.accent);
      break;
    case 'two-heads':
      // Two heads side by side on the one pair of shoulders.
      for (const o of [-1, 1]) blob(F, fr, h(0, o * 0.17, 0.02), [0.13 * s, 0.12 * s, 0.13 * s], c);
      blob(F, fr, h(-0.01, -0.17, 0.14), [0.06 * s, 0.06 * s, 0.05 * s], look.accent);
      break;
  }
}

function face(k: Kit, h: (f: number, side: number, up: number) => V3, s: number, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  switch (look.face) {
    case 'goggles':
      block(F, fr, h(0.1, 0, 0.04), 0.04 * s, 0.21 * s, 0.06 * s, PAINT.glass);
      break;
    case 'glasses':
      for (const o of [-0.045, 0.045]) block(F, fr, h(0.11, o, 0.03), 0.01 * s, 0.06 * s, 0.04 * s, PAINT.glass);
      break;
    case 'mask':
      blob(F, fr, h(0.05, 0, -0.01), [0.075 * s, 0.105 * s, 0.12 * s], look.head === 'hood' ? WHT : [0.85, 0.85, 0.8]);
      break;
    case 'beard':
      blob(F, fr, h(0.06, 0, -0.09), [0.07 * s, 0.1 * s, 0.09 * s], look.tint);
      break;
  }
}

function back(k: Kit, a: PersonAnchors, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const s = a.s;
  const b = a.bulk;
  const bx = -0.15 * b * s;
  const sh = a.shoulder;
  const p = (f: number, side: number, up: number): V3 => [bx + f * s, side * s, up * s];
  const [top, , gear] = look.wear;
  switch (look.back) {
    case 'wings':
    case 'bat-wings': {
      // Two wings spread up and out from the shoulder blades: the silhouette from above and behind.
      const col = look.back === 'bat-wings' ? look.accent : look.head === 'witch' ? BLK : STONE;
      for (const o of [-1, 1]) {
        tube(F, fr, p(-0.03, o * 0.1, sh / s - 0.05), p(-0.12, o * 0.75, sh / s + 0.35), 0.05 * s, 0.02 * s, col, 6);
        block(F, fr, p(-0.1, o * 0.45, sh / s - 0.05), 0.04 * s, 0.6 * s, 0.6 * s, col);
      }
      break;
    }
    case 'cape':
      block(F, fr, p(-0.03, 0, (a.hip / s + sh / s) / 2 - 0.15), 0.05 * s, 0.55 * b * s, (sh - a.hip) / s * s + 0.5 * s, gear);
      break;
    case 'coat':
      // A long coat: its skirt to the knees, wider than the legs.
      block(F, fr, [-0.03 * s, 0, a.hip - 0.22 * s], 0.34 * b * s, 0.54 * b * s, 0.62 * s, top);
      break;
    case 'turret':
      block(F, fr, p(-0.1, 0, sh / s - 0.2), 0.22 * s, 0.34 * s, 0.32 * s, gear);
      tube(F, fr, p(-0.1, 0, sh / s), p(-0.1, 0, sh / s + 0.12), 0.08 * s, 0.08 * s, PAINT.metal, 8);
      tube(F, fr, p(-0.05, 0, sh / s + 0.16), p(0.35, 0, sh / s + 0.16), 0.035 * s, 0.03 * s, PAINT.dark, 6);
      blob(F, fr, p(-0.1, 0, sh / s + 0.16), [0.09 * s, 0.09 * s, 0.07 * s], look.accent);
      break;
    case 'tank':
      tube(F, fr, p(-0.12, -0.1, sh / s - 0.45), p(-0.12, -0.1, sh / s + 0.05), 0.1 * s, 0.1 * s, look.accent, 10);
      tube(F, fr, p(-0.12, 0.1, sh / s - 0.45), p(-0.12, 0.1, sh / s + 0.05), 0.1 * s, 0.1 * s, look.accent, 10);
      break;
    case 'quiver':
      tube(F, fr, p(-0.06, -0.12, sh / s - 0.45), p(-0.08, 0.15, sh / s + 0.2), 0.06 * s, 0.07 * s, BRN, 8);
      for (const o of [-0.02, 0.02]) tube(F, fr, p(-0.08, 0.15 + o, sh / s + 0.2), p(-0.09, 0.19 + o, sh / s + 0.32), 0.01 * s, 0.01 * s, look.accent, 4);
      break;
    case 'books':
      for (const [o, u, c] of [[-0.12, 0.1, look.accent], [0.1, 0.25, RED], [0, 0.45, BLUE]] as const)
        block(F, fr, p(-0.1, o, sh / s - 0.5 + u), 0.08 * s, 0.24 * s, 0.32 * s, c);
      break;
    case 'tail':
      tube(F, fr, [-0.12 * s, 0, a.hip - 0.05 * s], [-0.55 * s, 0.1 * s, a.hip - 0.3 * s], 0.06 * s, 0.025 * s, look.tint, 6);
      tube(F, fr, [-0.55 * s, 0.1 * s, a.hip - 0.3 * s], [-0.8 * s, 0.25 * s, 0.05 * s], 0.025 * s, 0.01 * s, look.tint, 6);
      break;
    case 'cage':
      // A cage on the back, its bars upright.
      block(F, fr, p(-0.18, 0, sh / s - 0.15), 0.32 * s, 0.4 * s, 0.03 * s, PAINT.metal);
      block(F, fr, p(-0.18, 0, sh / s + 0.25), 0.32 * s, 0.4 * s, 0.03 * s, PAINT.metal);
      for (const o of [-0.18, -0.06, 0.06, 0.18]) tube(F, fr, p(-0.3, o, sh / s - 0.15), p(-0.3, o, sh / s + 0.25), 0.012 * s, 0.012 * s, PAINT.metal, 4);
      break;
    case 'crate':
      block(F, fr, p(-0.12, 0, sh / s - 0.25), 0.24 * s, 0.4 * s, 0.45 * s, BRN);
      block(F, fr, p(-0.245, 0, sh / s - 0.25), 0.01 * s, 0.3 * s, 0.05 * s, look.accent);
      break;
    case 'banner':
      // A pole above the head with a flag in the hero's colour.
      tube(F, fr, p(-0.08, 0.12, sh / s - 0.5), p(-0.1, 0.12, sh / s + 0.95), 0.022 * s, 0.02 * s, DBRN, 5);
      block(F, fr, p(-0.1, 0.34, sh / s + 0.62), 0.03 * s, 0.42 * s, 0.6 * s, look.accent);
      break;
    case 'quills':
      // A back bristling with quills, pointing up and back.
      for (let i = 0; i < 9; i++) {
        const o = ((i % 3) - 1) * 0.16;
        const u = sh / s - 0.5 + Math.floor(i / 3) * 0.25;
        tube(F, fr, p(-0.05, o, u), p(-0.42, o * 1.8, u + 0.4), 0.04 * s, 0.004 * s, look.tint, 4);
      }
      break;
    case 'goblin': {
      // A small rider on the shoulders, waving a flask.
      const u = sh / s;
      block(F, fr, p(0.1, 0, u + 0.22), 0.2 * s, 0.28 * s, 0.32 * s, look.accent);
      blob(F, fr, p(0.12, 0, u + 0.48), [0.1 * s, 0.1 * s, 0.1 * s], [0.45, 0.62, 0.3]);
      for (const o of [-1, 1]) tube(F, fr, p(0.12, o * 0.04, u + 0.48), p(0.1, o * 0.2, u + 0.56), 0.03 * s, 0.005 * s, [0.45, 0.62, 0.3], 4);
      blob(F, fr, p(0.2, 0.25, u + 0.45), [0.06 * s, 0.06 * s, 0.08 * s], GLOW);
      break;
    }
    case 'ring':
      // A dark disc round the body at the waist.
      ring(F, fr, 0, 0, a.hip + 0.1 * s, 0.7 * s, look.accent, 1, 24, 0.2 * b * s);
      break;
    case 'barrel':
      tube(F, fr, p(-0.15, -0.24, sh / s - 0.3), p(-0.15, 0.24, sh / s - 0.3), 0.2 * s, 0.2 * s, BRN, 10);
      tube(F, fr, p(-0.15, -0.25, sh / s - 0.3), p(-0.15, -0.21, sh / s - 0.3), 0.21 * s, 0.21 * s, look.accent, 10);
      break;
    case 'blades':
      for (const o of [-1, 1]) tube(F, fr, p(-0.06, o * 0.25, sh / s - 0.55), p(-0.08, -o * 0.25, sh / s + 0.4), 0.025 * s, 0.01 * s, PAINT.metal, 4);
      break;
  }
}

function hand(k: Kit, a: PersonAnchors, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const s = a.s;
  const b = a.bulk;
  const sh = a.shoulder;
  const [hx, hy, hz] = a.hands;
  const ac = look.accent;
  switch (look.hand) {
    case 'whip':
      tube(F, fr, [hx, hy + 0.15 * s, hz], [hx + 0.4 * s, 0.45 * s, 0.4 * s], 0.02 * s, 0.012 * s, DBRN, 4);
      tube(F, fr, [hx + 0.4 * s, 0.45 * s, 0.4 * s], [hx + 0.9 * s, 0.35 * s, 0.05 * s], 0.012 * s, 0.006 * s, DBRN, 4);
      break;
    case 'katana':
      tube(F, fr, [hx, hy, hz], [hx + 0.2 * s, hy, hz + 0.05 * s], 0.02 * s, 0.02 * s, BLK, 4);
      tube(F, fr, [hx + 0.2 * s, hy, hz + 0.05 * s], [hx + 1.05 * s, hy, hz + 0.3 * s], 0.018 * s, 0.006 * s, PAINT.metal, 4);
      break;
    case 'rapier':
      blob(F, fr, [hx, hy, hz], [0.05 * s, 0.05 * s, 0.05 * s], GOLD);
      tube(F, fr, [hx, hy, hz], [hx + 1.0 * s, hy, hz + 0.1 * s], 0.01 * s, 0.004 * s, PAINT.metal, 4);
      break;
    case 'bow':
      // The grip in the hands, the bow at the off side.
      tube(F, fr, [hx, hy, hz], [hx + 0.12 * s, -0.2 * s, hz], 0.02 * s, 0.02 * s, BRN, 4);
      tube(F, fr, [hx, -0.2 * s, hz + 0.6 * s], [hx + 0.12 * s, -0.2 * s, hz], 0.02 * s, 0.02 * s, BRN, 4);
      tube(F, fr, [hx + 0.12 * s, -0.2 * s, hz], [hx, -0.2 * s, hz - 0.6 * s], 0.02 * s, 0.02 * s, BRN, 4);
      tube(F, fr, [hx - 0.02 * s, -0.2 * s, hz + 0.6 * s], [hx - 0.02 * s, -0.2 * s, hz - 0.6 * s], 0.005 * s, 0.005 * s, LGRY, 4);
      break;
    case 'cards':
      // A fan of cards spread in the off hand.
      for (const o of [-0.08, -0.03, 0.02, 0.07]) block(F, fr, [0.32 * s, -0.25 * b * s + o * s, sh - 0.12 * s + Math.abs(o) * -0.3 * s], 0.01 * s, 0.06 * s, 0.09 * s, o < 0 ? WHT : ac);
      break;
    case 'cleaver':
      block(F, fr, [0.34 * s, -0.3 * b * s, sh - 0.3 * s], 0.24 * s, 0.02 * s, 0.14 * s, PAINT.metal);
      tube(F, fr, [0.18 * s, -0.3 * b * s, sh - 0.3 * s], [0.24 * s, -0.3 * b * s, sh - 0.3 * s], 0.02 * s, 0.02 * s, DBRN, 4);
      break;
    case 'claws':
      for (const o of [-1, 1])
        for (const d of [-0.03, 0, 0.03]) tube(F, fr, [hx + 0.02 * s, o * 0.12 * s + d * s, hz], [hx + 0.2 * s, o * 0.14 * s + d * s, hz - 0.04 * s], 0.012 * s, 0.003 * s, ac, 4);
      break;
    case 'staff':
      tube(F, fr, [hx, hy + 0.1 * s, 0.05 * s], [hx + 0.05 * s, hy + 0.1 * s, a.head[2] + 0.35 * s], 0.025 * s, 0.025 * s, DBRN, 6);
      blob(F, fr, [hx + 0.05 * s, hy + 0.1 * s, a.head[2] + 0.4 * s], [0.07 * s, 0.07 * s, 0.07 * s], ac);
      break;
    case 'scythe':
      tube(F, fr, [hx, hy, 0.1 * s], [hx, hy, a.head[2] + 0.4 * s], 0.025 * s, 0.025 * s, DBRN, 6);
      block(F, fr, [hx + 0.25 * s, hy, a.head[2] + 0.38 * s], 0.5 * s, 0.02 * s, 0.08 * s, PAINT.metal);
      break;
    case 'lasso':
      ring(F, fr, 0.3 * s, 0.4 * s, sh + 0.3 * s, 0.22 * s, TAN, 1, 16, 0.19 * s);
      break;
    case 'chain':
      for (let i = 0; i < 5; i++) blob(F, fr, [hx + (0.12 + i * 0.12) * s, 0.25 * s, hz - i * 0.08 * s], [0.04 * s, 0.025 * s, 0.04 * s], PAINT.metal);
      break;
    case 'big-gun':
      // A cannon on the right arm: longer and thicker than any rifle.
      tube(F, fr, [0.05 * s, 0.3 * b * s, sh - 0.1 * s], [0.95 * s, 0.3 * b * s, sh - 0.15 * s], 0.12 * s, 0.09 * s, PAINT.dark, 10);
      blob(F, fr, [0.95 * s, 0.3 * b * s, sh - 0.15 * s], [0.04 * s, 0.09 * s, 0.09 * s], ac);
      break;
    case 'syringe':
      tube(F, fr, [hx, hy + 0.12 * s, hz + 0.1 * s], [hx + 0.35 * s, hy + 0.12 * s, hz + 0.1 * s], 0.05 * s, 0.05 * s, [0.85, 0.9, 0.95], 8);
      tube(F, fr, [hx + 0.35 * s, hy + 0.12 * s, hz + 0.1 * s], [hx + 0.55 * s, hy + 0.12 * s, hz + 0.1 * s], 0.008 * s, 0.004 * s, PAINT.metal, 4);
      block(F, fr, [hx + 0.17 * s, hy + 0.12 * s, hz + 0.1 * s], 0.2 * s, 0.06 * s, 0.03 * s, ac);
      break;
    case 'suitcase':
      // Carried at the side, against the leg.
      block(F, fr, [0.05 * s, (0.185 * b + 0.055) * s, 0.35 * s], 0.42 * s, 0.12 * s, 0.32 * s, BRN);
      block(F, fr, [0.05 * s, (0.185 * b + 0.055) * s, 0.53 * s], 0.12 * s, 0.03 * s, 0.04 * s, ac);
      break;
    case 'shield':
      // A riot shield in front, the team's colour along its top.
      block(F, fr, [0.45 * s, -0.08 * s, 0.75 * s], 0.05 * s, 0.68 * s, 1.2 * s, [0.24, 0.25, 0.27]);
      block(k.team, fr, [0.48 * s, -0.08 * s, 1.3 * s], 0.02 * s, 0.6 * s, 0.06 * s, WHITE_SHADE);
      break;
    case 'glow':
      // Power in the hands: a ball of light before each.
      for (const o of [-1, 1]) blob(F, fr, [hx + 0.08 * s, o * 0.15 * s, hz + 0.05 * s], [0.08 * s, 0.08 * s, 0.08 * s], ac, 0.85);
      break;
    case 'hook':
      // A chain thrown forward ending in a great hook.
      tube(F, fr, [hx, hy, hz], [hx + 0.85 * s, 0.3 * s, hz - 0.3 * s], 0.025 * s, 0.025 * s, PAINT.metal, 4);
      tube(F, fr, [hx + 0.85 * s, 0.3 * s, hz - 0.3 * s], [hx + 1.0 * s, 0.3 * s, hz], 0.04 * s, 0.03 * s, PAINT.metal, 5);
      tube(F, fr, [hx + 1.0 * s, 0.3 * s, hz], [hx + 0.85 * s, 0.3 * s, hz + 0.15 * s], 0.03 * s, 0.005 * s, PAINT.metal, 5);
      break;
    case 'axe':
    case 'club':
      // A long haft over the shoulder: an axe's broad blade, or a club's heavy head.
      tube(F, fr, [hx, hy + 0.1 * s, hz], [hx - 0.1 * s, hy + 0.2 * s, sh + 0.55 * s], 0.03 * s, 0.03 * s, DBRN, 5);
      if (look.hand === 'axe') block(F, fr, [hx - 0.02 * s, hy + 0.2 * s, sh + 0.45 * s], 0.42 * s, 0.03 * s, 0.32 * s, PAINT.metal);
      else blob(F, fr, [hx - 0.1 * s, hy + 0.2 * s, sh + 0.5 * s], [0.14 * s, 0.14 * s, 0.24 * s], ac);
      break;
    case 'twin-axes':
      for (const o of [-1, 1]) {
        tube(F, fr, [hx, hy + o * 0.06 * s, hz], [hx + 0.2 * s, o * 0.3 * b * s, hz + 0.4 * s], 0.025 * s, 0.025 * s, DBRN, 4);
        block(F, fr, [hx + 0.26 * s, o * 0.3 * b * s, hz + 0.36 * s], 0.2 * s, 0.03 * s, 0.18 * s, PAINT.metal);
      }
      break;
    case 'spear':
      tube(F, fr, [hx - 0.5 * s, hy + 0.15 * s, hz - 0.2 * s], [hx + 1.3 * s, hy + 0.15 * s, hz + 0.45 * s], 0.025 * s, 0.025 * s, DBRN, 4);
      tube(F, fr, [hx + 1.3 * s, hy + 0.15 * s, hz + 0.45 * s], [hx + 1.6 * s, hy + 0.15 * s, hz + 0.56 * s], 0.05 * s, 0.004 * s, ac, 5);
      break;
    case 'hammer':
      // A big two-handed hammer raised over the shoulder.
      tube(F, fr, [hx, hy, hz], [hx - 0.15 * s, hy + 0.15 * s, sh + 0.6 * s], 0.035 * s, 0.035 * s, DBRN, 5);
      block(F, fr, [hx - 0.15 * s, hy + 0.15 * s, sh + 0.65 * s], 0.5 * s, 0.26 * s, 0.26 * s, ac);
      break;
    case 'greatsword':
      // A blade as long as the hero is tall, held up before the body.
      tube(F, fr, [hx, hy, hz], [hx + 0.1 * s, hy, hz + 0.25 * s], 0.03 * s, 0.03 * s, BLK, 4);
      block(F, fr, [hx + 0.2 * s, hy, hz + 0.95 * s], 0.08 * s, 0.2 * s, 1.4 * s, PAINT.metal);
      block(F, fr, [hx + 0.1 * s, hy, hz + 0.25 * s], 0.06 * s, 0.4 * s, 0.05 * s, ac);
      break;
    case 'twin-blades':
      for (const o of [-1, 1]) tube(F, fr, [hx, hy + o * 0.06 * s, hz], [hx + 0.75 * s, o * 0.38 * b * s, hz - 0.1 * s], 0.025 * s, 0.006 * s, ac, 4);
      break;
    case 'mace':
      tube(F, fr, [hx, hy + 0.15 * s, hz], [hx + 0.55 * s, hy + 0.2 * s, hz + 0.35 * s], 0.03 * s, 0.03 * s, DBRN, 4);
      blob(F, fr, [hx + 0.6 * s, hy + 0.2 * s, hz + 0.4 * s], [0.14 * s, 0.14 * s, 0.14 * s], ac);
      break;
    case 'anchor':
      // A ship's anchor over the shoulder: the shank, the stock across it, the flukes.
      tube(F, fr, [hx, hy + 0.2 * s, hz], [hx - 0.4 * s, hy + 0.25 * s, sh + 0.9 * s], 0.06 * s, 0.06 * s, PAINT.metal, 6);
      tube(F, fr, [hx + 0.1 * s, hy - 0.05 * s, hz - 0.1 * s], [hx + 0.1 * s, hy + 0.5 * s, hz - 0.1 * s], 0.05 * s, 0.05 * s, PAINT.metal, 6);
      block(F, fr, [hx + 0.15 * s, hy + 0.2 * s, hz - 0.2 * s], 0.2 * s, 0.7 * s, 0.1 * s, ac);
      break;
    case 'brush':
      tube(F, fr, [hx - 0.3 * s, hy, hz - 0.3 * s], [hx + 0.9 * s, hy, hz + 0.35 * s], 0.025 * s, 0.025 * s, DBRN, 4);
      blob(F, fr, [hx + 1.0 * s, hy, hz + 0.4 * s], [0.12 * s, 0.06 * s, 0.06 * s], ac);
      break;
    case 'orbs':
      // Three glowing orbs circling the head.
      for (let i = 0; i < 3; i++) {
        const t = (i / 3) * Math.PI * 2;
        blob(F, fr, [a.head[0] + Math.cos(t) * 0.18 * s, Math.sin(t) * 0.18 * s, a.head[2] + 0.1 * s], [0.08 * s, 0.08 * s, 0.08 * s], i === 0 ? ac : i === 1 ? ICE : FIRE, 0.9);
      }
      break;
    case 'revolvers':
      for (const o of [-1, 1]) block(F, fr, [hx + 0.15 * s, hy + o * 0.09 * s, hz + 0.05 * s], 0.3 * s, 0.04 * s, 0.1 * s, PAINT.dark);
      break;
    case 'glaive':
      // A round throwing blade held out at the side.
      ring(F, fr, hx + 0.1 * s, 0.45 * s, sh, 0.28 * s, ac, 1, 16, 0.18 * s);
      break;
    case 'crossbow':
      block(F, fr, [hx + 0.2 * s, hy, hz + 0.05 * s], 0.5 * s, 0.05 * s, 0.06 * s, DBRN);
      tube(F, fr, [hx + 0.4 * s, hy - 0.3 * s, hz + 0.05 * s], [hx + 0.4 * s, hy + 0.3 * s, hz + 0.05 * s], 0.02 * s, 0.02 * s, ac, 4);
      break;
    case 'spade':
      tube(F, fr, [hx - 0.3 * s, hy, hz - 0.3 * s], [hx + 0.6 * s, hy, hz + 0.25 * s], 0.025 * s, 0.025 * s, DBRN, 4);
      block(F, fr, [hx + 0.72 * s, hy, hz + 0.32 * s], 0.25 * s, 0.2 * s, 0.03 * s, PAINT.metal);
      break;
    case 'lantern':
      tube(F, fr, [hx, hy + 0.1 * s, 0.05 * s], [hx + 0.05 * s, hy + 0.1 * s, a.head[2] + 0.4 * s], 0.025 * s, 0.025 * s, DBRN, 6);
      tube(F, fr, [hx + 0.05 * s, hy + 0.1 * s, a.head[2] + 0.4 * s], [hx + 0.25 * s, hy + 0.1 * s, a.head[2] + 0.45 * s], 0.02 * s, 0.02 * s, DBRN, 4);
      block(F, fr, [hx + 0.25 * s, hy + 0.1 * s, a.head[2] + 0.3 * s], 0.12 * s, 0.12 * s, 0.16 * s, ac, 0.9);
      break;
    case 'fists':
      for (const o of [-1, 1]) blob(F, fr, [hx + 0.05 * s, hy + o * 0.09 * s, hz], [0.1 * s, 0.1 * s, 0.1 * s], ac);
      break;
  }
}

/** Viscous: a slime as tall as a short man, rounded, a bowler hat on top and two eyes. */
function slime(k: Kit, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const s = look.height / 1.8;
  const col = look.wear[0];
  blob(F, fr, [0, 0, 0.45 * s], [0.5 * s, 0.5 * s, 0.45 * s], col, 0.9, 8, 14);
  blob(F, fr, [0.05 * s, 0, 1.0 * s], [0.33 * s, 0.33 * s, 0.33 * s], col, 0.9, 8, 14);
  blob(F, fr, [0.08 * s, 0, 1.38 * s], [0.18 * s, 0.18 * s, 0.14 * s], look.accent, 0.95);
  for (const o of [-1, 1]) blob(F, fr, [0.33 * s, o * 0.1 * s, 1.08 * s], [0.04 * s, 0.05 * s, 0.06 * s], BLK);
  head(k, (f, side, up) => [0.05 * s + f * s, side * s, 1.45 * s + up * s], s, look);
  // The team's colour as a band round the middle.
  tube(k.team, fr, [0, 0, 0.62 * s], [0, 0, 0.7 * s], 0.47 * s, 0.45 * s, WHITE_SHADE, 16);
}

/** Mo & Krill: a burrowing beast with a banded shell, its rider sitting on it with a shotgun. */
function rider(k: Kit, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const shell = look.wear[2];
  // Krill: a long rounded shell with bands, a snout forward, four stubby legs.
  blob(F, fr, [0, 0, 0.62], [0.9, 0.62, 0.55], shell, 1, 8, 14);
  for (const f of [-0.45, -0.15, 0.15, 0.45]) tube(F, fr, [f, 0, 0.62], [f + 0.06, 0, 0.62], 0.62, 0.62, [0.5, 0.4, 0.28], 14);
  tube(F, fr, [0.75, 0, 0.55], [1.25, 0, 0.42], 0.24, 0.08, [0.62, 0.52, 0.4], 8);
  for (const [f, o] of [[0.5, -1], [0.5, 1], [-0.5, -1], [-0.5, 1]] as const) tube(F, fr, [f, o * 0.4, 0.3], [f + 0.1, o * 0.48, 0.02], 0.12, 0.1, DBRN, 6);
  // Mo: a small figure sitting on top.
  const s = 0.75;
  block(F, fr, [-0.05, 0, 1.3], 0.24 * s, 0.4 * s, 0.5 * s, look.wear[0]);
  blob(F, fr, [-0.03, 0, 1.62], [0.12, 0.11, 0.12], [0.55, 0.45, 0.4]);
  blob(F, fr, [-0.04, 0, 1.7], [0.13, 0.12, 0.07], look.tint);
  for (const o of [-1, 1]) block(F, fr, [0.1, o * 0.25, 1.15], 0.3, 0.1, 0.1, look.wear[1]);
  tube(F, fr, [0.05, 0.12, 1.35], [0.75, 0.1, 1.3], 0.04, 0.03, PAINT.dark, 6);
  // The team's colour as a saddle cloth.
  block(k.team, fr, [-0.05, 0, 1.14], 0.6, 1.0, 0.04, WHITE_SHADE);
}

/** Bebop: a robot's broad body on one big wheel, a hook on one arm and a cannon on the other. */
function wheelBot(k: Kit, look: HeroLook): void {
  const F = k.fixed;
  const fr = k.fr;
  const s = look.height / 1.8;
  const [body, , metal] = look.wear;
  tube(F, fr, [0, -0.12 * s, 0.35 * s], [0, 0.12 * s, 0.35 * s], 0.35 * s, 0.35 * s, PAINT.tyre, 16);
  block(F, fr, [0, 0, 0.8 * s], 0.3 * s, 0.3 * s, 0.3 * s, metal);
  block(F, fr, [0, 0, 1.25 * s], 0.55 * s, 0.8 * s, 0.6 * s, body);
  block(F, fr, [0.05 * s, 0, 1.68 * s], 0.32 * s, 0.32 * s, 0.26 * s, metal);
  block(F, fr, [0.215 * s, 0, 1.7 * s], 0.02 * s, 0.22 * s, 0.06 * s, look.accent);
  // The cannon on the right, the hook on the left.
  tube(F, fr, [0.05 * s, 0.5 * s, 1.3 * s], [1.0 * s, 0.5 * s, 1.25 * s], 0.15 * s, 0.11 * s, PAINT.dark, 10);
  blob(F, fr, [1.0 * s, 0.5 * s, 1.25 * s], [0.04 * s, 0.11 * s, 0.11 * s], look.accent);
  tube(F, fr, [0.05 * s, -0.5 * s, 1.3 * s], [0.55 * s, -0.55 * s, 1.1 * s], 0.06 * s, 0.05 * s, metal, 6);
  tube(F, fr, [0.55 * s, -0.55 * s, 1.1 * s], [0.75 * s, -0.55 * s, 1.25 * s], 0.04 * s, 0.02 * s, PAINT.metal, 6);
  // The team's colour across the chest.
  block(k.team, fr, [0.28 * s, 0, 1.3 * s], 0.02 * s, 0.6 * s, 0.12 * s, WHITE_SHADE);
}
