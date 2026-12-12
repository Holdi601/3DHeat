/**
 * Dota 2's heroes, each as a figure of their own, as Deadlock's are
 * (`deadlockHeroes.ts`): most are people in their clothes and build with
 * what tells them apart from above and from three-quarters at replay
 * distance (the headgear, what is on the back, what is in the hands); the
 * rest are what they are in the game: riders on a horse, a big cat, a lizard
 * or a bat; centaurs; serpents from the waist down; floating spirits; winged
 * beasts (a dragon with two heads, a firebird, a gargoyle); spiders, a
 * scorpion and a beetle; a walking tree, little machines, a flying machine,
 * a cart and a ball of light. The team shows as a ring on the ground and in
 * the team's colour on the body.
 *
 * Own simplified designs after the heroes' public descriptions and names,
 * never after a game file or model. Sizes are those of the hero arena
 * figures (`moba.ts`): a human hero 1.8 m, the others as big as they stand
 * beside one in the game (a rock giant about 3 m, a walking tree 3.5 m).
 */

import { finish, into, newKit, LOCAL, PAINT, type Kit, type Template } from './kit';
import { blob, block, ring, tube } from './parts';
import { personInto, type PersonAnchors } from './infantry';
import { dress, type HeroLook } from './deadlockHeroes';
import type { Frame3, Rgb } from '../race/geometry';

/** What a hero's figure is built as. `person` is a standing hero (`HeroLook`), the rest are below. */
export type DotaBody =
  | 'person'
  | 'robe' // a person in a robe to the ground, hovering a little: no legs show
  | 'spirit' // floating above the ground, the body ending in a wisp
  | 'serpent' // a person's upper body on a coiled snake's tail
  | 'centaur' // a person's upper body on a four-legged body
  | 'rider' // a person astride a mount (`mount`)
  | 'flyer' // a winged beast hovering (`wing`)
  | 'beast' // a four-legged beast of its own (`beast`)
  | 'bug' // a many-legged creature (`bug`)
  | 'mech' // a small machine walking on two legs, its driver inside (`mech`)
  | 'gyro' // a small flying machine with a rotor
  | 'cart' // a wheeled cart with a crew and a load of bombs
  | 'tree' // a walking tree
  | 'orb'; // a ball of light with tendrils

export type Mount = 'horse' | 'cat' | 'lizard' | 'bat' | 'wolf';
export type Wing = 'dragon' | 'twin' | 'bird' | 'gargoyle' | 'fairy' | 'wyvern';
export type Beast = 'demon' | 'frog';
export type Bug = 'spider' | 'scorpion' | 'beetle' | 'moth';
export type Mech = 'rockets' | 'clock' | 'saw';

export interface DotaHero {
  /** The game's code name after `npc_dota_hero_` (`nevermore` for Shadow Fiend). */
  code: string;
  /** Their name as people say it (the converter's `hero` column). */
  name: string;
  body: DotaBody;
  /** The person, or the rider/upper body; for other bodies its colours: `wear` main, second, third; `tint`, `accent`. */
  look: HeroLook;
  mount?: Mount;
  wing?: Wing;
  beast?: Beast;
  bug?: Bug;
  mech?: Mech;
  /** The mount's, beast's or machine's size: its length (or height for a tree), metres. */
  size?: number;
}

type V3 = [number, number, number];

// Colours.
const BLK: Rgb = [0.1, 0.1, 0.11];
const CHAR: Rgb = [0.22, 0.23, 0.24];
const GRY: Rgb = [0.45, 0.46, 0.48];
const LGRY: Rgb = [0.7, 0.71, 0.72];
const WHT: Rgb = [0.9, 0.9, 0.88];
const NAVY: Rgb = [0.13, 0.18, 0.34];
const BLUE: Rgb = [0.2, 0.38, 0.72];
const SKY: Rgb = [0.45, 0.65, 0.95];
const ICE: Rgb = [0.6, 0.85, 1.0];
const TEAL: Rgb = [0.1, 0.55, 0.55];
const CYAN: Rgb = [0.2, 0.8, 0.85];
const GRN: Rgb = [0.18, 0.42, 0.22];
const LIME: Rgb = [0.55, 0.85, 0.2];
const JADE: Rgb = [0.25, 0.6, 0.45];
const OLV: Rgb = [0.36, 0.4, 0.22];
const KHK: Rgb = [0.6, 0.53, 0.36];
const TAN: Rgb = [0.72, 0.6, 0.42];
const BRN: Rgb = [0.4, 0.27, 0.15];
const DBRN: Rgb = [0.25, 0.17, 0.1];
const RED: Rgb = [0.72, 0.14, 0.12];
const CRIM: Rgb = [0.55, 0.05, 0.1];
const MAROON: Rgb = [0.42, 0.1, 0.14];
const ORNG: Rgb = [0.92, 0.45, 0.1];
const FIRE: Rgb = [1.0, 0.55, 0.12];
const YEL: Rgb = [0.92, 0.8, 0.18];
const GOLD: Rgb = [0.85, 0.66, 0.2];
const PURP: Rgb = [0.4, 0.2, 0.58];
const DPURP: Rgb = [0.22, 0.1, 0.32];
const VIOLET: Rgb = [0.6, 0.35, 0.95];
const PINK: Rgb = [0.92, 0.45, 0.7];
const STONE: Rgb = [0.55, 0.56, 0.6];
const BONE: Rgb = [0.88, 0.84, 0.72];
const ELECTRIC: Rgb = [0.55, 0.8, 1.0];
const GLOW: Rgb = [0.35, 1.0, 0.45];
const SKIN: Rgb = PAINT.skin;
const RUST: Rgb = [0.6, 0.3, 0.15];
const BRONZE: Rgb = [0.62, 0.45, 0.22];
const WATER: Rgb = [0.25, 0.55, 0.9];
const SAND: Rgb = [0.78, 0.66, 0.42];
const FUR: Rgb = [0.55, 0.55, 0.58];
const PANDA: Rgb = [0.92, 0.9, 0.85];
const PLUM: Rgb = [0.5, 0.15, 0.35];

/** A look with the defaults most heroes share filled in. */
const L = (wear: [Rgb, Rgb, Rgb], height: number, bulk: number, head: HeroLook['head'], tint: Rgb, accent: Rgb, more: Partial<HeroLook> = {}): HeroLook => ({
  wear,
  height,
  bulk,
  head,
  tint,
  accent,
  carry: 'none',
  ...more,
});

const H = (code: string, name: string, body: DotaBody, look: HeroLook, more: Partial<DotaHero> = {}): DotaHero => ({ code, name, body, look, ...more });

/** Every hero, by code name. */
export const DOTA_HEROES: DotaHero[] = [
  H('antimage', 'Anti-Mage', 'person', L([PURP, CHAR, VIOLET], 1.85, 0.95, 'pony', DPURP, CYAN, { hand: 'twin-blades' })),
  H('axe', 'Axe', 'person', L([RED, BLK, GRY], 2.2, 1.45, 'pony', BLK, RED, { hand: 'axe' })),
  H('bane', 'Bane', 'beast', L([DPURP, PURP, BLK], 2.0, 1, 'bald', DPURP, VIOLET), { beast: 'demon', size: 2.6 }),
  H('bloodseeker', 'Bloodseeker', 'person', L([CRIM, BLK, GOLD], 1.85, 1.0, 'mohawk', GOLD, CRIM, { hand: 'twin-blades', face: 'mask' })),
  H('crystal_maiden', 'Crystal Maiden', 'person', L([SKY, WHT, ICE], 1.7, 0.85, 'hood', BLUE, ICE, { hand: 'staff', back: 'cape' })),
  H('drow_ranger', 'Drow Ranger', 'person', L([NAVY, GRY, LGRY], 1.75, 0.85, 'hood', LGRY, ICE, { hand: 'bow', back: 'quiver' })),
  H('earthshaker', 'Earthshaker', 'person', L([BRN, TAN, STONE], 2.3, 1.5, 'bald', BRN, ORNG, { hand: 'club' })),
  H('juggernaut', 'Juggernaut', 'person', L([ORNG, BRN, TAN], 1.8, 1.05, 'tiki', BONE, ORNG, { hand: 'katana' })),
  H('mirana', 'Mirana', 'rider', L([WHT, PURP, GOLD], 1.7, 0.85, 'hair', WHT, GOLD, { hand: 'bow' }), { mount: 'cat', size: 2.4 }),
  H('morphling', 'Morphling', 'spirit', L([WATER, WATER, SKY], 2.0, 1.1, 'flame', WATER, ICE, { hand: 'glow' })),
  H('nevermore', 'Shadow Fiend', 'person', L([BLK, BLK, CRIM], 2.1, 1.1, 'horns', BLK, RED, { hand: 'glow', back: 'blades' })),
  H('phantom_lancer', 'Phantom Lancer', 'person', L([TEAL, NAVY, GOLD], 1.9, 0.95, 'plume', GOLD, TEAL, { hand: 'spear' })),
  H('puck', 'Puck', 'flyer', L([CYAN, VIOLET, PINK], 1, 1, 'bald', VIOLET, CYAN), { wing: 'fairy', size: 1.3 }),
  H('pudge', 'Pudge', 'person', L([[0.62, 0.55, 0.45], BRN, RUST], 2.4, 1.9, 'bald', [0.5, 0.55, 0.4], RUST, { hand: 'hook' })),
  H('razor', 'Razor', 'spirit', L([DPURP, PURP, ELECTRIC], 2.0, 1.0, 'hair', ELECTRIC, ELECTRIC, { hand: 'whip' })),
  H('sand_king', 'Sand King', 'bug', L([SAND, BRN, GOLD], 1, 1, 'bald', SAND, ORNG), { bug: 'scorpion', size: 2.8 }),
  H('storm_spirit', 'Storm Spirit', 'person', L([BLUE, NAVY, ELECTRIC], 1.7, 1.0, 'bald', WHT, ELECTRIC, { hand: 'glow', face: 'beard' })),
  H('sven', 'Sven', 'person', L([NAVY, BLK, GRY], 2.0, 1.3, 'plume', GRY, BLUE, { hand: 'greatsword', back: 'cape' })),
  H('tiny', 'Tiny', 'person', L([STONE, STONE, GRY], 3.0, 1.9, 'rock', STONE, LIME)),
  H('vengefulspirit', 'Vengeful Spirit', 'person', L([SKY, NAVY, ICE], 1.8, 0.85, 'hair', NAVY, ICE, { back: 'wings', hand: 'glow' })),
  H('windrunner', 'Windranger', 'person', L([GRN, OLV, BRN], 1.7, 0.85, 'hair', [0.8, 0.3, 0.1], LIME, { hand: 'bow', back: 'quiver' })),
  H('zuus', 'Zeus', 'person', L([WHT, WHT, GOLD], 1.85, 1.0, 'hair', WHT, ELECTRIC, { hand: 'glow', face: 'beard' })),
  H('kunkka', 'Kunkka', 'person', L([NAVY, WHT, GOLD], 1.9, 1.1, 'tricorn', BLK, GOLD, { hand: 'rapier', back: 'coat' })),
  H('lina', 'Lina', 'person', L([RED, ORNG, GOLD], 1.7, 0.85, 'flame', FIRE, FIRE, { hand: 'glow' })),
  H('lion', 'Lion', 'person', L([MAROON, BLK, BRN], 1.8, 0.9, 'horns', BRN, RED, { hand: 'claws', back: 'cape' })),
  H('shadow_shaman', 'Shadow Shaman', 'person', L([YEL, BRN, RED], 1.6, 0.9, 'headdress', RED, YEL, { hand: 'staff' })),
  H('slardar', 'Slardar', 'serpent', L([BLUE, TEAL, GRY], 2.1, 1.2, 'plume', TEAL, GOLD, { hand: 'mace' })),
  H('tidehunter', 'Tidehunter', 'person', L([JADE, TEAL, GRY], 2.4, 1.9, 'tusks', JADE, BRN, { hand: 'anchor' })),
  H('witch_doctor', 'Witch Doctor', 'person', L([OLV, BRN, BONE], 1.6, 0.85, 'tiki', BONE, GLOW, { hand: 'staff', back: 'cage' })),
  H('lich', 'Lich', 'spirit', L([NAVY, DPURP, ICE], 2.0, 1.0, 'horns', BONE, ICE, { hand: 'glow' })),
  H('riki', 'Riki', 'person', L([DPURP, BLK, PURP], 1.4, 0.85, 'horns', BLK, VIOLET, { hand: 'twin-blades', back: 'tail' })),
  H('enigma', 'Enigma', 'person', L([BLK, DPURP, VIOLET], 2.0, 1.1, 'dome', DPURP, VIOLET, { back: 'ring', hand: 'glow' })),
  H('tinker', 'Tinker', 'mech', L([RED, GOLD, GRY], 1, 1, 'cap', GRY, ORNG), { mech: 'rockets', size: 1.6 }),
  H('sniper', 'Sniper', 'person', L([BRN, KHK, GRY], 1.3, 0.9, 'wide-hat', KHK, ORNG, { carry: 'sniper', face: 'goggles' })),
  H('necrolyte', 'Necrophos', 'robe', L([GRN, BLK, LIME], 1.95, 1.0, 'hood', BLK, LIME, { hand: 'scythe' })),
  H('warlock', 'Warlock', 'robe', L([CRIM, MAROON, GOLD], 1.8, 1.0, 'bald', WHT, FIRE, { hand: 'lantern', face: 'beard', back: 'books' })),
  H('beastmaster', 'Beastmaster', 'person', L([BRN, DBRN, FUR], 2.0, 1.3, 'horns', BONE, ORNG, { hand: 'twin-axes', back: 'cape' })),
  H('queenofpain', 'Queen of Pain', 'person', L([MAROON, BLK, PINK], 1.7, 0.8, 'horns', CRIM, PINK, { back: 'bat-wings' })),
  H('venomancer', 'Venomancer', 'person', L([LIME, GRN, OLV], 1.8, 1.0, 'mohawk', OLV, LIME, { back: 'tail', hand: 'claws' })),
  H('faceless_void', 'Faceless Void', 'person', L([PURP, NAVY, STONE], 1.9, 1.2, 'tusks', VIOLET, CYAN, { hand: 'mace' })),
  H('skeleton_king', 'Wraith King', 'person', L([GRN, BLK, BONE], 2.1, 1.3, 'crown', GOLD, GLOW, { hand: 'greatsword', back: 'cape' })),
  H('death_prophet', 'Death Prophet', 'spirit', L([[0.4, 0.75, 0.6], BLK, JADE], 1.9, 0.9, 'hair', WHT, GLOW, { back: 'cape' })),
  H('phantom_assassin', 'Phantom Assassin', 'person', L([CHAR, NAVY, LGRY], 1.75, 0.85, 'veil', LGRY, TEAL, { hand: 'katana' })),
  H('pugna', 'Pugna', 'person', L([BONE, OLV, GLOW], 1.3, 0.8, 'horns', BONE, GLOW, { hand: 'staff' })),
  H('templar_assassin', 'Templar Assassin', 'person', L([DPURP, BLK, VIOLET], 1.7, 0.85, 'hood', DPURP, PINK, { hand: 'claws' })),
  H('viper', 'Viper', 'flyer', L([LIME, GRN, OLV], 1, 1, 'bald', GRN, LIME), { wing: 'wyvern', size: 3.0 }),
  H('luna', 'Luna', 'rider', L([NAVY, BLUE, LGRY], 1.7, 0.85, 'plume', LGRY, CYAN, { hand: 'glaive' }), { mount: 'cat', size: 2.6 }),
  H('dragon_knight', 'Dragon Knight', 'person', L([CRIM, GRY, GRY], 1.9, 1.15, 'helmet', GRY, RED, { hand: 'shield', back: 'blades' })),
  H('dazzle', 'Dazzle', 'person', L([[0.3, 0.55, 0.85], PURP, YEL], 1.5, 0.8, 'headdress', PINK, YEL, { hand: 'staff' })),
  H('rattletrap', 'Clockwerk', 'mech', L([BRONZE, RUST, GOLD], 1, 1, 'helmet', BRONZE, ORNG), { mech: 'clock', size: 1.5 }),
  H('leshrac', 'Leshrac', 'centaur', L([WHT, LGRY, PURP], 1.8, 0.9, 'horns', BLK, PURP), { size: 2.0 }),
  H('furion', "Nature's Prophet", 'person', L([GRN, BRN, OLV], 1.9, 0.95, 'antlers', BRN, LIME, { hand: 'staff', back: 'cape' })),
  H('life_stealer', 'Lifestealer', 'person', L([[0.7, 0.45, 0.4], MAROON, RED], 1.6, 0.85, 'bald', BLK, RED, { hand: 'claws' })),
  H('dark_seer', 'Dark Seer', 'person', L([NAVY, PURP, GOLD], 2.0, 1.1, 'dome', [0.35, 0.45, 0.75], GOLD, { hand: 'mace', back: 'cape' })),
  H('clinkz', 'Clinkz', 'person', L([BONE, BLK, ORNG], 1.75, 0.8, 'flame', FIRE, ORNG, { hand: 'bow', back: 'quiver' })),
  H('omniknight', 'Omniknight', 'person', L([WHT, GOLD, LGRY], 1.95, 1.2, 'helmet', GOLD, GOLD, { hand: 'hammer', back: 'cape' })),
  H('enchantress', 'Enchantress', 'centaur', L([PINK, LIME, BRN], 1.6, 0.8, 'antlers', BRN, PINK, { hand: 'spear' }), { size: 1.6 }),
  H('huskar', 'Huskar', 'person', L([RUST, BRN, BONE], 1.8, 1.0, 'mohawk', RED, FIRE, { hand: 'spear' })),
  H('night_stalker', 'Night Stalker', 'person', L([NAVY, BLK, DPURP], 2.4, 1.6, 'horns', DPURP, VIOLET, { back: 'bat-wings', hand: 'claws' })),
  H('broodmother', 'Broodmother', 'bug', L([BLK, CRIM, RED], 1, 1, 'bald', BLK, RED), { bug: 'spider', size: 2.6 }),
  H('bounty_hunter', 'Bounty Hunter', 'person', L([ORNG, BRN, GRY], 1.4, 0.85, 'ears', BRN, YEL, { hand: 'twin-blades' })),
  H('weaver', 'Weaver', 'bug', L([GOLD, OLV, CYAN], 1, 1, 'bald', GOLD, CYAN), { bug: 'moth', size: 1.8 }),
  H('jakiro', 'Jakiro', 'flyer', L([BLUE, RED, GOLD], 1, 1, 'bald', BLUE, FIRE), { wing: 'twin', size: 3.2 }),
  H('batrider', 'Batrider', 'rider', L([KHK, BRN, GRY], 1.4, 0.85, 'cap', BRN, FIRE, { hand: 'glow', face: 'goggles' }), { mount: 'bat', size: 1.8 }),
  H('chen', 'Chen', 'rider', L([BLUE, GOLD, WHT], 1.7, 0.95, 'bald', WHT, GOLD, { hand: 'staff', face: 'beard' }), { mount: 'horse', size: 2.4 }),
  H('spectre', 'Spectre', 'spirit', L([DPURP, BLK, VIOLET], 2.3, 1.0, 'veil', DPURP, VIOLET, { hand: 'twin-blades' })),
  H('doom_bringer', 'Doom', 'person', L([CRIM, BLK, FIRE], 2.6, 1.6, 'big-horns', CRIM, FIRE, { hand: 'greatsword', back: 'bat-wings' })),
  H('ancient_apparition', 'Ancient Apparition', 'spirit', L([ICE, SKY, WHT], 2.4, 1.1, 'horns', SKY, ICE, { hand: 'claws' })),
  H('ursa', 'Ursa', 'person', L([DBRN, BRN, TAN], 2.1, 1.6, 'ears', DBRN, ORNG, { hand: 'claws' })),
  H('spirit_breaker', 'Spirit Breaker', 'person', L([NAVY, BLUE, GRY], 2.2, 1.6, 'big-horns', BLUE, CYAN, { hand: 'chain' })),
  H('gyrocopter', 'Gyrocopter', 'gyro', L([YEL, RED, GRY], 1, 1, 'cap', BRN, ORNG), { size: 2.2 }),
  H('alchemist', 'Alchemist', 'person', L([[0.55, 0.62, 0.45], BRN, GOLD], 2.4, 1.6, 'bald', [0.45, 0.55, 0.35], GOLD, { back: 'goblin', hand: 'fists' })),
  H('invoker', 'Invoker', 'person', L([GOLD, PURP, WHT], 1.85, 0.9, 'hair', WHT, VIOLET, { hand: 'orbs', back: 'cape' })),
  H('silencer', 'Silencer', 'person', L([PURP, NAVY, LGRY], 1.85, 0.9, 'hood', PURP, CYAN, { hand: 'glaive', back: 'cape' })),
  H('obsidian_destroyer', 'Outworld Destroyer', 'flyer', L([BLK, NAVY, CYAN], 1, 1, 'bald', NAVY, CYAN), { wing: 'gargoyle', size: 2.6 }),
  H('lycan', 'Lycan', 'person', L([GRY, DBRN, LGRY], 2.0, 1.25, 'ears', FUR, YEL, { hand: 'claws', back: 'cape' })),
  H('brewmaster', 'Brewmaster', 'person', L([PANDA, RED, BLK], 2.0, 1.6, 'ears', BLK, RED, { hand: 'staff', back: 'barrel' })),
  H('shadow_demon', 'Shadow Demon', 'spirit', L([CRIM, BLK, RED], 2.0, 0.9, 'horns', BLK, RED, { hand: 'claws' })),
  H('lone_druid', 'Lone Druid', 'person', L([BRN, GRN, FUR], 1.75, 0.95, 'hood', FUR, LIME, { hand: 'staff', back: 'cape' })),
  H('chaos_knight', 'Chaos Knight', 'rider', L([MAROON, BLK, GRY], 1.9, 1.1, 'big-horns', BLK, CRIM, { hand: 'mace' }), { mount: 'horse', size: 2.6 }),
  H('meepo', 'Meepo', 'person', L([BRN, DBRN, GRY], 1.3, 0.85, 'ears', GRY, ORNG, { hand: 'spade' })),
  H('treant', 'Treant Protector', 'tree', L([BRN, DBRN, GRN], 1, 1, 'bald', GRN, LIME), { size: 3.6 }),
  H('ogre_magi', 'Ogre Magi', 'person', L([BLUE, BRN, GOLD], 2.4, 1.8, 'two-heads', [0.35, 0.5, 0.85], RED, { hand: 'club' })),
  H('undying', 'Undying', 'person', L([[0.4, 0.45, 0.35], DBRN, GRY], 2.1, 1.25, 'bald', BONE, GLOW, { hand: 'claws', face: 'mask' })),
  H('rubick', 'Rubick', 'person', L([GRN, LIME, GOLD], 1.75, 0.85, 'horns', GRN, GOLD, { hand: 'staff', back: 'cape', face: 'mask' })),
  H('disruptor', 'Disruptor', 'rider', L([BLUE, SKY, GRY], 1.7, 1.0, 'tusks', SKY, ELECTRIC, { hand: 'glow' }), { mount: 'lizard', size: 2.6 }),
  H('nyx_assassin', 'Nyx Assassin', 'bug', L([NAVY, BLUE, CYAN], 1, 1, 'bald', NAVY, CYAN), { bug: 'beetle', size: 1.8 }),
  H('naga_siren', 'Naga Siren', 'serpent', L([TEAL, CYAN, GOLD], 1.8, 0.9, 'hair', CRIM, CYAN, { hand: 'twin-blades' })),
  H('keeper_of_the_light', 'Keeper of the Light', 'rider', L([WHT, GOLD, BLUE], 1.6, 0.9, 'wide-hat', WHT, YEL, { hand: 'staff', face: 'beard' }), { mount: 'horse', size: 2.4 }),
  H('wisp', 'Io', 'orb', L([WHT, ICE, CYAN], 1, 1, 'bald', ICE, CYAN), { size: 0.9 }),
  H('visage', 'Visage', 'flyer', L([STONE, GRY, TEAL], 1, 1, 'bald', STONE, CYAN), { wing: 'gargoyle', size: 2.2 }),
  H('slark', 'Slark', 'person', L([NAVY, BLK, TEAL], 1.6, 0.9, 'mohawk', TEAL, CYAN, { hand: 'katana', back: 'tail' })),
  H('medusa', 'Medusa', 'serpent', L([JADE, LIME, GOLD], 1.9, 0.9, 'snakes', LIME, GOLD, { hand: 'bow' })),
  H('troll_warlord', 'Troll Warlord', 'person', L([SKY, BRN, BONE], 1.85, 1.05, 'mohawk', ORNG, ORNG, { hand: 'twin-axes' })),
  H('centaur', 'Centaur Warrunner', 'centaur', L([BRN, DBRN, GRY], 2.1, 1.3, 'horns', DBRN, RED, { hand: 'axe' }), { size: 2.6 }),
  H('magnataur', 'Magnus', 'person', L([FUR, BRN, BONE], 2.2, 1.5, 'horn', DBRN, ORNG, { hand: 'spear' })),
  H('shredder', 'Timbersaw', 'mech', L([GRN, RUST, GRY], 1, 1, 'cap', GRY, ORNG), { mech: 'saw', size: 2.2 }),
  H('bristleback', 'Bristleback', 'person', L([BRN, DBRN, TAN], 1.9, 1.6, 'ears', TAN, ORNG, { back: 'quills', hand: 'fists' })),
  H('tusk', 'Tusk', 'person', L([WHT, NAVY, SKY], 2.1, 1.6, 'tusks', LGRY, SKY, { hand: 'fists' })),
  H('skywrath_mage', 'Skywrath Mage', 'person', L([WHT, GOLD, BLUE], 1.9, 0.9, 'beak', WHT, GOLD, { back: 'wings', hand: 'staff' })),
  H('abaddon', 'Abaddon', 'rider', L([NAVY, BLK, TEAL], 1.9, 1.1, 'helmet', NAVY, TEAL, { hand: 'greatsword' }), { mount: 'horse', size: 2.6 }),
  H('elder_titan', 'Elder Titan', 'person', L([BLUE, NAVY, GOLD], 2.6, 1.5, 'bald', SKY, CYAN, { hand: 'hammer', face: 'beard' })),
  H('legion_commander', 'Legion Commander', 'person', L([CRIM, GOLD, GRY], 1.85, 1.0, 'plume', GOLD, RED, { hand: 'rapier', back: 'banner' })),
  H('ember_spirit', 'Ember Spirit', 'person', L([ORNG, RED, GOLD], 1.8, 0.95, 'flame', FIRE, YEL, { hand: 'katana' })),
  H('earth_spirit', 'Earth Spirit', 'person', L([JADE, GRN, STONE], 1.9, 1.3, 'rock', JADE, GLOW, { hand: 'fists' })),
  H('terrorblade', 'Terrorblade', 'person', L([TEAL, BLK, CYAN], 2.1, 1.05, 'big-horns', TEAL, CYAN, { hand: 'twin-blades', back: 'bat-wings' })),
  H('phoenix', 'Phoenix', 'flyer', L([FIRE, ORNG, YEL], 1, 1, 'bald', FIRE, YEL), { wing: 'bird', size: 2.4 }),
  H('oracle', 'Oracle', 'person', L([ORNG, DBRN, GOLD], 1.9, 0.9, 'turban', ORNG, YEL, { hand: 'glow', back: 'cape' })),
  H('techies', 'Techies', 'cart', L([RED, BRN, GOLD], 1, 1, 'cap', BRN, YEL), { size: 2.0 }),
  H('winter_wyvern', 'Winter Wyvern', 'flyer', L([ICE, SKY, WHT], 1, 1, 'bald', SKY, WHT), { wing: 'dragon', size: 3.2 }),
  H('arc_warden', 'Arc Warden', 'person', L([BLUE, NAVY, ELECTRIC], 1.9, 0.95, 'flat', NAVY, ELECTRIC, { hand: 'glow', back: 'cape' })),
  H('abyssal_underlord', 'Underlord', 'person', L([GRN, DPURP, GRY], 2.6, 1.7, 'big-horns', GRN, LIME, { hand: 'claws', back: 'cape' })),
  H('monkey_king', 'Monkey King', 'person', L([RED, GOLD, BRN], 1.75, 0.9, 'ears', GOLD, GOLD, { hand: 'staff', back: 'tail' })),
  H('dark_willow', 'Dark Willow', 'person', L([BLK, PLUM, LIME], 1.3, 0.75, 'horns', PLUM, LIME, { back: 'wings', hand: 'glow' })),
  H('pangolier', 'Pangolier', 'person', L([BLUE, TAN, ORNG], 1.5, 1.1, 'fedora', BLUE, ORNG, { hand: 'rapier', back: 'quills' })),
  H('grimstroke', 'Grimstroke', 'person', L([BLK, CHAR, CRIM], 2.0, 0.85, 'hood', CHAR, CRIM, { hand: 'brush', back: 'cape' })),
  H('mars', 'Mars', 'person', L([CRIM, BRONZE, GOLD], 2.0, 1.25, 'plume', BRONZE, RED, { hand: 'spear', back: 'cape' })),
  H('hoodwink', 'Hoodwink', 'person', L([RUST, OLV, BRN], 1.2, 0.85, 'ears', RUST, LIME, { hand: 'crossbow', back: 'tail' })),
  H('snapfire', 'Snapfire', 'rider', L([BLUE, PINK, GOLD], 1.4, 0.9, 'bun', WHT, ORNG, { carry: 'shotgun', face: 'goggles' }), { mount: 'lizard', size: 2.8 }),
  H('void_spirit', 'Void Spirit', 'person', L([VIOLET, DPURP, PINK], 1.85, 0.95, 'plume', DPURP, PINK, { hand: 'glow' })),
  H('dawnbreaker', 'Dawnbreaker', 'person', L([GOLD, BLK, WHT], 2.1, 1.1, 'flame', YEL, YEL, { hand: 'hammer' })),
  H('marci', 'Marci', 'person', L([RED, BLK, YEL], 1.6, 0.85, 'pony', CRIM, YEL, { hand: 'fists' })),
  H('primal_beast', 'Primal Beast', 'person', L([RUST, DBRN, BONE], 3.0, 2.0, 'big-horns', DBRN, ORNG, { hand: 'fists', back: 'quills' })),
  H('muerta', 'Muerta', 'person', L([BLK, BLK, LIME], 1.75, 0.85, 'cowboy', BLK, GLOW, { hand: 'revolvers', face: 'mask' })),
  H('kez', 'Kez', 'person', L([TEAL, NAVY, GOLD], 1.8, 0.95, 'beak', NAVY, ORNG, { hand: 'katana', back: 'wings' })),
  H('ringmaster', 'Ringmaster', 'person', L([RED, BLK, WHT], 1.9, 0.95, 'top-hat', BLK, GOLD, { hand: 'cards', back: 'crate', face: 'mask' })),
  H('largo', 'Largo', 'beast', L([JADE, LIME, GOLD], 1, 1, 'bald', JADE, GOLD), { beast: 'frog', size: 1.7 }),
];

/** Horses' coats by rider; others white. Chaos Knight's Armageddon is a dark steed with fire about it, not a red one. */
const HORSE: Record<string, Rgb> = { chaos_knight: [0.22, 0.05, 0.06], abaddon: NAVY, chen: BRN };

/** By code name. */
export const DOTA_BY_CODE: Record<string, DotaHero> = Object.fromEntries(DOTA_HEROES.map((h) => [h.code, h]));

/** A hero's figure name: `dota-<code with dashes>` (`dota-crystal-maiden`). */
export function dotaFigureName(code: string): string {
  return `dota-${code.replace(/_/g, '-')}`;
}

const WHITE_SHADE: Rgb = [0.95, 0.95, 0.95];

/** The kit's frame moved `fwd` forward and `up` up: what a part built in it stands on. */
function shifted(fwd: number, up: number): Frame3 {
  return { ...LOCAL, o: [fwd, up, 0] };
}

/** Builds a hero's figure, the team's ring under it. */
export function buildDotaHero(hero: DotaHero, groundRing = true): Template {
  const k = newKit();
  const look = hero.look;
  let reach = 0.55 * Math.max(1, look.bulk) * (look.height / 1.8);
  // Hovering ones show the team on the body: a ring on the ground under them would stand clear of them.
  const hovering = hero.body === 'flyer' || hero.body === 'orb' || hero.body === 'gyro' || hero.bug === 'moth' || hero.mount === 'bat';
  switch (hero.body) {
    case 'person': {
      const a = personInto(k, { carry: look.carry, stance: 'stand', height: look.height, bulk: look.bulk, helmet: false, pack: false, vest: false, outfit: { top: look.wear[0], bottom: look.wear[1], gear: look.wear[2] } });
      dress(k, a, look);
      into(k, -1);
      break;
    }
    case 'robe':
    case 'spirit':
    case 'serpent': {
      const lift = hero.body === 'robe' ? 0.08 : hero.body === 'spirit' ? 0.6 : 0.35;
      const s = look.height / 1.8;
      k.fr = shifted(0, lift);
      const a = upperInto(k, look);
      dress(k, a, look);
      k.fr = LOCAL;
      const hip = a.hip + lift;
      if (hero.body === 'robe') {
        // A robe from the waist to the ground.
        tube(k.fixed, LOCAL, [0, 0, hip], [0, 0, 0.02], 0.26 * look.bulk * s, 0.36 * look.bulk * s, look.wear[1], 12);
      } else if (hero.body === 'spirit') {
        // The body thins into a wisp trailing behind and down.
        tube(k.fixed, LOCAL, [0, 0, hip], [-0.25 * s, 0, lift * 0.5], 0.24 * look.bulk * s, 0.12 * s, look.wear[1], 10, 0.9);
        tube(k.fixed, LOCAL, [-0.25 * s, 0, lift * 0.5], [-0.6 * s, 0, 0.1], 0.12 * s, 0.02 * s, look.wear[2], 8, 0.8);
      } else {
        // A snake's tail from the waist, down and back in a coil on the ground.
        const c = look.wear[1];
        const pts: V3[] = [[0, 0, hip], [-0.1 * s, 0, 0.3], [-0.7 * s, 0.35 * s, 0.2], [-1.3 * s, 0.1 * s, 0.17], [-1.6 * s, -0.4 * s, 0.13], [-1.3 * s, -0.75 * s, 0.1]];
        for (let i = 0; i + 1 < pts.length; i++) tube(k.fixed, LOCAL, pts[i], pts[i + 1], (0.24 - i * 0.04) * s * look.bulk, (0.2 - i * 0.04) * s * look.bulk, c, 10);
        reach = 0.9 * s;
      }
      break;
    }
    case 'centaur': {
      const Lh = hero.size ?? 2.4;
      const q = quadInto(k, { L: Lh, leg: Lh * 0.38, girth: Lh * 0.16, col: look.wear[1], col2: look.wear[2], neck: -1, tail: 0.35 });
      // The upper body rises from the front of the beast's.
      k.fr = shifted(Lh * 0.3, q.back - 0.08 - 0.92 * (look.height / 1.8));
      const a = upperInto(k, look);
      dress(k, a, look);
      k.fr = LOCAL;
      reach = Lh * 0.45;
      break;
    }
    case 'rider': {
      const Lm = hero.size ?? 2.4;
      const m = hero.mount ?? 'horse';
      let seat: number;
      if (m === 'bat') {
        seat = flyerInto(k, { wing: 'bat', L: Lm, col: look.wear[2], col2: DBRN, wingCol: [0.3, 0.22, 0.18], hover: 1.4 });
      } else {
        const opts: QuadOpts =
          m === 'horse'
            ? { L: Lm, leg: Lm * 0.42, girth: Lm * 0.15, col: HORSE[hero.code] ?? WHT, col2: scale(HORSE[hero.code] ?? WHT, 0.7), neck: 1, head: 1, tail: 0.3, mane: look.wear[1] }
            : m === 'cat'
              ? { L: Lm, leg: Lm * 0.26, girth: Lm * 0.15, col: hero.code === 'luna' ? NAVY : WHT, col2: scale(hero.code === 'luna' ? NAVY : WHT, 0.8), neck: 0.3, head: 1.1, tail: 0.45, ears: true }
              : m === 'wolf'
                ? { L: Lm, leg: Lm * 0.3, girth: Lm * 0.13, col: FUR, col2: GRY, neck: 0.4, head: 1, tail: 0.4, ears: true }
                : { L: Lm, leg: Lm * 0.16, girth: Lm * 0.14, col: hero.code === 'snapfire' ? [0.75, 0.45, 0.2] : TEAL, col2: look.wear[2], neck: 0.1, head: 1.2, tail: 0.6, spikes: look.accent };
        seat = quadInto(k, opts).back;
      }
      // The rider: their upper body over the beast's back, legs down its flanks.
      const s = look.height / 1.8;
      k.fr = shifted(-0.05 * Lm, seat - 0.92 * s);
      const a = upperInto(k, look);
      dress(k, a, look);
      for (const o of [-1, 1]) tube(k.fixed, k.fr, [0.05 * s, o * 0.12 * s, 0.92 * s], [0.25 * s, o * 0.32 * s, 0.5 * s], 0.08 * s, 0.06 * s, look.wear[1], 6);
      if (look.carry === 'shotgun') tube(k.fixed, k.fr, [0.1 * s, 0.1 * s, a.shoulder - 0.15 * s], [1.0 * s, 0.05 * s, a.shoulder - 0.2 * s], 0.05 * s, 0.04 * s, PAINT.dark, 6);
      k.fr = LOCAL;
      // The team's colour as a saddle cloth.
      block(k.team, LOCAL, [-0.05 * Lm, 0, seat - 0.02], 0.5, 0.9 * Math.max(1, Lm / 2.4), 0.04, WHITE_SHADE);
      reach = Lm * 0.45;
      break;
    }
    case 'flyer': {
      const Lf = hero.size ?? 2.5;
      const w = hero.wing ?? 'dragon';
      const hover = w === 'fairy' ? 1.2 : 1.6;
      flyerInto(k, { wing: w, L: Lf, col: look.wear[0], col2: look.wear[1], wingCol: look.wear[2], accent: look.accent, hover });
      reach = Lf * 0.4;
      break;
    }
    case 'beast':
      reach = beastInto(k, hero);
      break;
    case 'bug':
      reach = bugInto(k, hero);
      break;
    case 'mech':
      reach = mechInto(k, hero);
      break;
    case 'gyro':
      reach = gyroInto(k, hero);
      break;
    case 'cart':
      reach = cartInto(k, hero);
      break;
    case 'tree':
      reach = treeInto(k, hero);
      break;
    case 'orb':
      reach = orbInto(k, hero);
      break;
  }
  if (groundRing && !hovering) {
    const r = Math.max(0.5, reach);
    ring(k.team, LOCAL, 0, 0, 0.015, r, WHITE_SHADE, 1, 28, 0.82 * r);
  }
  return finish(k, 'ground');
}

/**
 * A person from the hips up, standing on `k.fr`'s origin as a whole person
 * would (hips 0.92 m up at 1.8 m tall): torso, arms, head. The anchors are a
 * standing person's, for `dress`.
 */
function upperInto(k: Kit, look: HeroLook): PersonAnchors {
  const F = k.fixed;
  const fr = k.fr;
  const s = look.height / 1.8;
  const b = look.bulk;
  const v = (f: number, side: number, up: number): V3 => [f * s, side * s, up * s];
  const hip = 0.92;
  const chest = hip + 0.58;
  const shoulder = chest - 0.06;
  const [top] = look.wear;
  block(F, fr, v(0, 0, (hip + chest) / 2), 0.26 * b * s, 0.44 * b * s, (chest - hip) * s, top);
  blob(F, fr, v(0.02, 0, chest + 0.14), v(0.11, 0.1, 0.12), SKIN);
  const hands = v(0.42, 0.04, shoulder - 0.2);
  for (const side of [-0.25 * b, 0.25 * b]) tube(F, fr, v(0, side, shoulder), hands, 0.05 * b * s, 0.045 * b * s, scale(top, 0.85), 5);
  return { prone: false, supine: false, head: v(0.02, 0, chest + 0.14), hip: hip * s, chest: chest * s, shoulder: shoulder * s, hands, bulk: b, s };
}

function scale(c: Rgb, k: number): Rgb {
  return [c[0] * k, c[1] * k, c[2] * k];
}

interface QuadOpts {
  /** Nose to rump, metres. */
  L: number;
  /** Leg length. */
  leg: number;
  /** Body's half height. */
  girth: number;
  col: Rgb;
  col2: Rgb;
  /** The neck: -1 none (a centaur), 0 level, 1 raised high (a horse). */
  neck: number;
  head?: number;
  tail?: number;
  mane?: Rgb;
  spikes?: Rgb;
  ears?: boolean;
}

/** A four-legged body along the forward axis; returns the height of its back. */
function quadInto(k: Kit, q: QuadOpts): { back: number } {
  const F = k.fixed;
  const fr = LOCAL;
  const { L: Lq, leg, girth } = q;
  const up = leg + girth;
  blob(F, fr, [0, 0, up], [Lq * 0.36, girth * 0.95, girth], q.col, 1, 6, 12);
  for (const f of [-0.27, 0.27]) for (const o of [-1, 1]) tube(F, fr, [f * Lq, o * girth * 0.55, up - girth * 0.3], [f * Lq * 1.05, o * girth * 0.6, 0], girth * 0.3, girth * 0.22, q.col2, 6);
  if (q.neck >= 0) {
    const nb: V3 = [Lq * 0.32, 0, up + girth * 0.3];
    const nt: V3 = [Lq * (0.42 + 0.05 * (1 - q.neck)), 0, up + girth * (0.6 + 1.6 * q.neck)];
    tube(F, fr, nb, nt, girth * 0.55, girth * 0.4, q.col, 8);
    const hs = q.head ?? 1;
    blob(F, fr, [nt[0] + Lq * 0.08 * hs, 0, nt[2] - girth * 0.1 * q.neck], [Lq * 0.11 * hs, girth * 0.45 * hs, girth * 0.42 * hs], q.col, 1, 6, 10);
    if (q.mane) block(F, fr, [(nb[0] + nt[0]) / 2 - girth * 0.2, 0, (nb[2] + nt[2]) / 2 + girth * 0.35], Lq * 0.12, girth * 0.15, girth * (0.6 + q.neck), q.mane);
    if (q.ears) for (const o of [-1, 1]) tube(F, fr, [nt[0] + Lq * 0.04, o * girth * 0.25, nt[2] + girth * 0.25], [nt[0] + Lq * 0.02, o * girth * 0.32, nt[2] + girth * 0.65], girth * 0.12, 0.01, q.col, 4);
  }
  if (q.tail) tube(F, fr, [-Lq * 0.34, 0, up + girth * 0.2], [-Lq * (0.34 + q.tail), 0, up - girth * 0.6], girth * 0.2, girth * 0.05, q.mane ?? q.col, 6);
  if (q.spikes) for (let i = 0; i < 5; i++) tube(F, fr, [Lq * (0.25 - i * 0.13), 0, up + girth * 0.85], [Lq * (0.21 - i * 0.13), 0, up + girth * 1.45], girth * 0.15, 0.01, q.spikes, 4);
  return { back: up + girth * 0.9 };
}

interface FlyerOpts {
  wing: Wing | 'bat';
  L: number;
  col: Rgb;
  col2: Rgb;
  wingCol: Rgb;
  accent?: Rgb;
  hover: number;
}

/** A winged beast hovering at `hover`: body, neck(s) and head(s), wings spread, tail. Returns the height of its back. */
function flyerInto(k: Kit, w: FlyerOpts): number {
  const F = k.fixed;
  const fr = LOCAL;
  const { L: Lw, hover: z, col, col2, wingCol } = w;
  const ac = w.accent ?? col2;
  const g = Lw * 0.12;
  blob(F, fr, [0, 0, z], [Lw * 0.25, g, g], col, 1, 6, 12);
  const heads: number[] = w.wing === 'twin' ? [-1, 1] : [0];
  for (const o of heads) {
    const tip: V3 = [Lw * 0.45, o * Lw * 0.18, z + (w.wing === 'bird' || w.wing === 'fairy' ? g * 0.6 : g * 1.6)];
    tube(F, fr, [Lw * 0.18, o * g * 0.5, z + g * 0.3], tip, g * 0.5, g * 0.35, o > 0 ? ac : col, 8);
    blob(F, fr, [tip[0] + Lw * 0.06, tip[1], tip[2]], [Lw * 0.09, g * 0.5, g * 0.45], o > 0 ? ac : col, 1, 6, 10);
    if (w.wing === 'bird') tube(F, fr, [tip[0] + Lw * 0.12, tip[1], tip[2]], [tip[0] + Lw * 0.22, tip[1], tip[2] - g * 0.2], g * 0.2, 0.01, YEL, 5);
    if (w.wing === 'gargoyle' || w.wing === 'dragon') for (const s of [-1, 1]) tube(F, fr, [tip[0], tip[1] + s * g * 0.25, tip[2] + g * 0.3], [tip[0] - Lw * 0.1, tip[1] + s * g * 0.4, tip[2] + g * 1.1], g * 0.12, 0.01, BONE, 4);
  }
  // Wings: broad and swept for a dragon or a bat, wide and long-feathered for a bird, small and round for a faerie.
  const span = w.wing === 'fairy' ? Lw * 0.9 : w.wing === 'bird' ? Lw * 1.3 : Lw * 1.1;
  const chord = w.wing === 'fairy' ? Lw * 0.4 : Lw * 0.45;
  for (const s of [-1, 1]) {
    block(F, fr, [-Lw * 0.02, s * span * 0.32, z + g * 0.9], chord * 0.8, span * 0.42, 0.03, wingCol);
    block(F, fr, [-Lw * 0.1, s * span * 0.62, z + g * 1.4], chord * 0.6, span * 0.22, 0.03, wingCol);
    tube(F, fr, [Lw * 0.05, s * g * 0.8, z + g * 0.6], [-Lw * 0.02, s * span * 0.72, z + g * 1.6], g * 0.18, 0.01, col2, 4);
    if (w.wing === 'bird') for (const f of [-1, 0, 1]) tube(F, fr, [-Lw * 0.25, 0, z], [-Lw * 0.6, f * g * 1.5, z - g * 0.3], g * 0.25, 0.01, ac, 4);
  }
  if (w.wing !== 'bird') tube(F, fr, [-Lw * 0.24, 0, z], [-Lw * 0.62, 0, z - g * 1.2], g * 0.6, g * 0.08, col, 6);
  // Legs hanging: a gargoyle's and a wyvern's claws, a bat's feet.
  if (w.wing !== 'fairy' && w.wing !== 'bird') for (const s of [-1, 1]) tube(F, fr, [0, s * g * 0.6, z - g * 0.6], [Lw * 0.05, s * g * 0.7, z - g * 2.2], g * 0.25, g * 0.15, col2, 5);
  if (w.wing === 'fairy') for (const s of [-1, 1]) block(F, fr, [-Lw * 0.15, s * span * 0.35, z + g * 1.8], chord * 0.5, span * 0.3, 0.02, ac, 0.85);
  // The team's colour as a band round the body.
  tube(k.team, fr, [Lw * 0.02, 0, z], [-Lw * 0.06, 0, z], g * 1.04, g * 1.04, WHITE_SHADE, 12);
  return z + g;
}

function beastInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Lb = hero.size ?? 2;
  if (hero.beast === 'frog') {
    // A big frog sitting up, a lute on its back.
    const s = Lb / 1.7;
    blob(F, fr, [0, 0, 0.7 * s], [0.6 * s, 0.6 * s, 0.6 * s], look.wear[0], 1, 8, 12);
    blob(F, fr, [0.15 * s, 0, 1.3 * s], [0.42 * s, 0.5 * s, 0.32 * s], look.wear[1], 1, 6, 12);
    for (const o of [-1, 1]) {
      blob(F, fr, [0.35 * s, o * 0.25 * s, 1.55 * s], [0.12 * s, 0.12 * s, 0.12 * s], look.accent);
      blob(F, fr, [-0.1 * s, o * 0.6 * s, 0.25 * s], [0.45 * s, 0.22 * s, 0.25 * s], look.wear[0]);
      tube(F, fr, [0.2 * s, o * 0.5 * s, 0.9 * s], [0.55 * s, o * 0.35 * s, 0.6 * s], 0.08 * s, 0.07 * s, look.wear[0], 5);
    }
    blob(F, fr, [-0.55 * s, 0, 1.0 * s], [0.12 * s, 0.35 * s, 0.4 * s], BRN);
    tube(F, fr, [-0.55 * s, 0.2 * s, 1.3 * s], [-0.6 * s, 0.5 * s, 1.9 * s], 0.04 * s, 0.03 * s, DBRN, 4);
    tube(k.team, fr, [0, 0, 0.55 * s], [0, 0, 0.62 * s], 0.62 * s, 0.62 * s, WHITE_SHADE, 16);
    return 0.75 * s;
  }
  // A long, low demon on all fours: a hunched back, a long tail, arms reaching forward.
  const back = quadInto(k, { L: Lb, leg: Lb * 0.22, girth: Lb * 0.14, col: look.wear[0], col2: look.wear[1], neck: 0.2, head: 1.1, tail: 0.6, spikes: look.accent }).back;
  for (const o of [-1, 1]) blob(F, fr, [Lb * 0.56, o * Lb * 0.05, Lb * 0.42], [Lb * 0.02, Lb * 0.02, Lb * 0.02], look.accent);
  tube(k.team, fr, [-Lb * 0.05, 0, back - Lb * 0.12], [Lb * 0.05, 0, back - Lb * 0.12], Lb * 0.15, Lb * 0.15, WHITE_SHADE, 12);
  return Lb * 0.45;
}

function bugInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Lb = hero.size ?? 2;
  const [c0, c1, c2] = look.wear;
  const ac = look.accent;
  switch (hero.bug) {
    case 'spider': {
      // A spider: a great round abdomen behind, eight legs arched high round it.
      const z = Lb * 0.28;
      blob(F, fr, [-Lb * 0.22, 0, z + Lb * 0.08], [Lb * 0.28, Lb * 0.24, Lb * 0.22], c0, 1, 8, 12);
      blob(F, fr, [Lb * 0.15, 0, z], [Lb * 0.14, Lb * 0.13, Lb * 0.1], c1);
      blob(F, fr, [-Lb * 0.2, 0, z + Lb * 0.28], [Lb * 0.08, Lb * 0.08, Lb * 0.03], ac);
      for (const o of [-1, 1])
        for (let i = 0; i < 4; i++) {
          const f = Lb * (0.2 - i * 0.12);
          const knee: V3 = [f + Lb * 0.05 * (1.5 - i), o * Lb * 0.38, z + Lb * 0.3];
          tube(F, fr, [Lb * 0.12, o * Lb * 0.08, z], knee, Lb * 0.035, Lb * 0.03, c2, 4);
          tube(F, fr, knee, [f + Lb * 0.12 * (1.5 - i), o * Lb * 0.6, 0], Lb * 0.03, Lb * 0.01, c2, 4);
        }
      tube(k.team, fr, [Lb * 0.06, 0, z], [0, 0, z], Lb * 0.12, Lb * 0.12, WHITE_SHADE, 10);
      return Lb * 0.6;
    }
    case 'scorpion': {
      // A scorpion: a long low body, pincers forward, the tail curled up over the back with its sting.
      const z = Lb * 0.16;
      blob(F, fr, [0, 0, z], [Lb * 0.3, Lb * 0.15, Lb * 0.1], c0, 1, 6, 12);
      for (const o of [-1, 1]) {
        for (let i = 0; i < 3; i++) tube(F, fr, [Lb * (0.1 - i * 0.12), o * Lb * 0.12, z], [Lb * (0.08 - i * 0.14), o * Lb * 0.38, 0], Lb * 0.025, Lb * 0.012, c1, 4);
        tube(F, fr, [Lb * 0.25, o * Lb * 0.1, z], [Lb * 0.45, o * Lb * 0.25, z + Lb * 0.05], Lb * 0.035, Lb * 0.03, c1, 5);
        blob(F, fr, [Lb * 0.52, o * Lb * 0.25, z + Lb * 0.05], [Lb * 0.09, Lb * 0.05, Lb * 0.04], c2);
      }
      const tail: V3[] = [[-Lb * 0.28, 0, z + Lb * 0.03], [-Lb * 0.45, 0, z + Lb * 0.2], [-Lb * 0.42, 0, z + Lb * 0.45], [-Lb * 0.22, 0, z + Lb * 0.6]];
      for (let i = 0; i + 1 < tail.length; i++) tube(F, fr, tail[i], tail[i + 1], Lb * (0.07 - i * 0.012), Lb * (0.06 - i * 0.012), c0, 6);
      tube(F, fr, tail[3], [-Lb * 0.08, 0, z + Lb * 0.5], Lb * 0.04, 0.005, ac, 5);
      tube(k.team, fr, [Lb * 0.05, 0, z], [-Lb * 0.05, 0, z], Lb * 0.16, Lb * 0.16, WHITE_SHADE, 10);
      return Lb * 0.5;
    }
    case 'beetle': {
      // A beetle the height of a crouching man: a domed shell, a horn forward, mandibles and six legs.
      const z = Lb * 0.42;
      blob(F, fr, [-Lb * 0.05, 0, z], [Lb * 0.35, Lb * 0.26, Lb * 0.24], c0, 1, 8, 12);
      block(F, fr, [-Lb * 0.05, 0, z + Lb * 0.18], Lb * 0.55, Lb * 0.02, Lb * 0.1, ac);
      blob(F, fr, [Lb * 0.3, 0, z - Lb * 0.02], [Lb * 0.12, Lb * 0.12, Lb * 0.1], c1);
      tube(F, fr, [Lb * 0.36, 0, z + Lb * 0.05], [Lb * 0.55, 0, z + Lb * 0.35], Lb * 0.04, 0.005, ac, 5);
      for (const o of [-1, 1]) {
        tube(F, fr, [Lb * 0.38, o * Lb * 0.06, z - Lb * 0.06], [Lb * 0.55, o * Lb * 0.02, z - Lb * 0.12], Lb * 0.025, 0.005, c2, 4);
        for (let i = 0; i < 3; i++) tube(F, fr, [Lb * (0.15 - i * 0.17), o * Lb * 0.2, z - Lb * 0.1], [Lb * (0.2 - i * 0.2), o * Lb * 0.42, 0], Lb * 0.03, Lb * 0.015, c2, 4);
      }
      tube(k.team, fr, [Lb * 0.12, 0, z - Lb * 0.05], [Lb * 0.18, 0, z - Lb * 0.05], Lb * 0.16, Lb * 0.16, WHITE_SHADE, 10);
      return Lb * 0.45;
    }
    default: {
      // An upright insect hovering on four gauzy wings, long legs dangling.
      const z = Lb * 0.75;
      blob(F, fr, [0, 0, z], [Lb * 0.12, Lb * 0.1, Lb * 0.18], c0);
      blob(F, fr, [-Lb * 0.12, 0, z - Lb * 0.22], [Lb * 0.1, Lb * 0.08, Lb * 0.18], c1);
      blob(F, fr, [Lb * 0.05, 0, z + Lb * 0.22], [Lb * 0.08, Lb * 0.08, Lb * 0.08], c0);
      for (const o of [-1, 1]) {
        block(F, fr, [-Lb * 0.05, o * Lb * 0.35, z + Lb * 0.12], Lb * 0.28, Lb * 0.5, 0.02, c2, 0.8);
        block(F, fr, [-Lb * 0.15, o * Lb * 0.28, z - Lb * 0.02], Lb * 0.2, Lb * 0.38, 0.02, c2, 0.8);
        tube(F, fr, [Lb * 0.05, o * Lb * 0.03, z + Lb * 0.28], [Lb * 0.15, o * Lb * 0.12, z + Lb * 0.45], Lb * 0.012, 0.004, ac, 4);
        for (let i = 0; i < 3; i++) tube(F, fr, [0, o * Lb * 0.06, z - Lb * 0.05 * i], [Lb * (0.12 - i * 0.12), o * Lb * 0.2, z - Lb * 0.5], Lb * 0.015, Lb * 0.008, c1, 4);
      }
      tube(k.team, fr, [0, 0, z - Lb * 0.05], [0, 0, z + Lb * 0.05], Lb * 0.125, Lb * 0.125, WHITE_SHADE, 10);
      return Lb * 0.4;
    }
  }
}

function mechInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Hm = hero.size ?? 1.8;
  const s = Hm / 1.8;
  const [c0, c1, c2] = look.wear;
  const squat = hero.mech === 'clock';
  const hip = (squat ? 0.55 : 0.75) * s;
  // Two stubby mechanical legs, the body's box on them, the driver's head in a cockpit on top.
  for (const o of [-1, 1]) {
    block(F, fr, [0, o * 0.28 * s, hip / 2], 0.22 * s, 0.18 * s, hip, c2);
    block(F, fr, [0.08 * s, o * 0.28 * s, 0.05 * s], 0.4 * s, 0.24 * s, 0.1 * s, PAINT.dark);
  }
  const bw = (squat ? 0.95 : 0.8) * s;
  const bh = (squat ? 0.75 : 0.7) * s;
  if (squat) blob(F, fr, [0, 0, hip + bh / 2], [0.45 * s, bw / 2, bh / 2], c0, 1, 6, 12);
  else block(F, fr, [0, 0, hip + bh / 2], 0.7 * s, bw, bh, c0);
  blob(F, fr, [0.12 * s, 0, hip + bh + 0.12 * s], [0.13 * s, 0.13 * s, 0.13 * s], hero.code === 'rattletrap' ? c2 : SKIN);
  if (look.head === 'cap') blob(F, fr, [0.1 * s, 0, hip + bh + 0.22 * s], [0.14 * s, 0.14 * s, 0.07 * s], look.tint);
  else block(F, fr, [0.12 * s, 0, hip + bh + 0.15 * s], 0.28 * s, 0.28 * s, 0.26 * s, c2);
  const sh = hip + bh * 0.8;
  if (hero.mech === 'saw') {
    // Saw blades on both arms, upright, and a chimney.
    for (const o of [-1, 1]) {
      tube(F, fr, [0, o * bw * 0.55, sh], [0.5 * s, o * bw * 0.7, sh - 0.1 * s], 0.08 * s, 0.07 * s, c1, 5);
      tube(F, fr, [0.75 * s, o * bw * 0.68, sh - 0.1 * s], [0.75 * s, o * bw * 0.76, sh - 0.1 * s], 0.32 * s, 0.32 * s, LGRY, 14);
    }
    tube(F, fr, [-0.3 * s, 0.2 * s, hip + bh], [-0.35 * s, 0.2 * s, hip + bh + 0.6 * s], 0.08 * s, 0.08 * s, PAINT.dark, 6);
  } else if (hero.mech === 'rockets') {
    // A rocket pack on the back, a laser arm forward.
    block(F, fr, [-0.45 * s, 0, hip + bh * 0.8], 0.3 * s, 0.7 * s, 0.5 * s, c1);
    for (const o of [-0.2, 0, 0.2]) tube(F, fr, [-0.45 * s, o * s, hip + bh * 0.8 + 0.25 * s], [-0.45 * s, o * s, hip + bh * 0.8 + 0.55 * s], 0.07 * s, 0.01 * s, look.accent, 5);
    tube(F, fr, [0, 0.45 * s, sh], [0.7 * s, 0.45 * s, sh - 0.05 * s], 0.07 * s, 0.05 * s, c2, 6);
    blob(F, fr, [0.72 * s, 0.45 * s, sh - 0.05 * s], [0.06 * s, 0.06 * s, 0.06 * s], look.accent);
  } else {
    // A big clawed arm on one side, a hook launcher on the other.
    tube(F, fr, [0, 0.55 * s, sh], [0.55 * s, 0.65 * s, sh - 0.25 * s], 0.13 * s, 0.11 * s, c1, 6);
    blob(F, fr, [0.62 * s, 0.65 * s, sh - 0.3 * s], [0.15 * s, 0.12 * s, 0.15 * s], c2);
    tube(F, fr, [0, -0.55 * s, sh], [0.65 * s, -0.55 * s, sh], 0.07 * s, 0.07 * s, PAINT.dark, 6);
    tube(F, fr, [-0.35 * s, 0, hip + bh * 0.5], [-0.35 * s, 0, hip + bh + 0.35 * s], 0.06 * s, 0.06 * s, PAINT.dark, 6);
  }
  block(k.team, fr, [0.36 * s, 0, hip + bh * 0.55], 0.02 * s, bw * 0.8, 0.12 * s, WHITE_SHADE);
  return 0.6 * s;
}

function gyroInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Lg = hero.size ?? 2.2;
  const z = 1.3;
  // A little open flying machine: the pilot's tub, a rotor on a mast above, a tail with a fin, guns at the sides.
  blob(F, fr, [0, 0, z], [Lg * 0.25, Lg * 0.17, Lg * 0.14], look.wear[0], 1, 6, 12);
  blob(F, fr, [0.05 * Lg, 0, z + Lg * 0.18], [0.1, 0.1, 0.11], SKIN);
  blob(F, fr, [0.05 * Lg, 0, z + Lg * 0.24], [0.11, 0.11, 0.06], look.tint);
  tube(F, fr, [0, 0, z + Lg * 0.1], [0, 0, z + Lg * 0.42], 0.04, 0.04, PAINT.dark, 6);
  for (const a of [0, Math.PI / 2]) block(F, fr, [0, 0, z + Lg * 0.43], Math.cos(a) * Lg * 1.3 + 0.08, Math.sin(a) * Lg * 1.3 + 0.08, 0.03, look.wear[2]);
  tube(F, fr, [-Lg * 0.22, 0, z], [-Lg * 0.65, 0, z + Lg * 0.08], Lg * 0.05, Lg * 0.03, look.wear[1], 6);
  block(F, fr, [-Lg * 0.62, 0, z + Lg * 0.18], Lg * 0.12, 0.03, Lg * 0.2, look.wear[1]);
  for (const o of [-1, 1]) tube(F, fr, [Lg * 0.05, o * Lg * 0.2, z - 0.05], [Lg * 0.45, o * Lg * 0.2, z - 0.05], 0.05, 0.04, PAINT.dark, 6);
  tube(k.team, fr, [Lg * 0.06, 0, z], [-Lg * 0.06, 0, z], Lg * 0.18, Lg * 0.18, WHITE_SHADE, 12);
  return Lg * 0.35;
}

function cartInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Lc = hero.size ?? 2;
  // A two-wheeled cart, three little sappers in it, a barrel of explosives and a big round bomb.
  for (const o of [-1, 1]) tube(F, fr, [-0.1 * Lc, o * 0.45 * Lc, 0.3 * Lc], [-0.1 * Lc, o * 0.5 * Lc, 0.3 * Lc], 0.3 * Lc, 0.3 * Lc, DBRN, 12);
  block(k.team, fr, [0, 0, 0.45 * Lc], 0.9 * Lc, 0.8 * Lc, 0.25 * Lc, WHITE_SHADE);
  block(F, fr, [0, 0, 0.62 * Lc], 0.9 * Lc, 0.82 * Lc, 0.1 * Lc, BRN);
  tube(F, fr, [0.45 * Lc, 0, 0.45 * Lc], [0.8 * Lc, 0, 0.3 * Lc], 0.03 * Lc, 0.03 * Lc, DBRN, 4);
  for (const [f, o, c] of [[0.25, -0.22, look.wear[0]], [0.25, 0.22, look.accent], [0, 0, look.wear[1]]] as const) {
    blob(F, fr, [f * Lc, o * Lc, 0.8 * Lc], [0.09 * Lc, 0.09 * Lc, 0.12 * Lc], c);
    blob(F, fr, [f * Lc, o * Lc, 0.98 * Lc], [0.07 * Lc, 0.07 * Lc, 0.07 * Lc], [0.5, 0.65, 0.35]);
  }
  tube(F, fr, [-0.3 * Lc, -0.2 * Lc, 0.67 * Lc], [-0.3 * Lc, -0.2 * Lc, 1.0 * Lc], 0.13 * Lc, 0.13 * Lc, RED, 10);
  blob(F, fr, [-0.3 * Lc, 0.2 * Lc, 0.85 * Lc], [0.18 * Lc, 0.18 * Lc, 0.18 * Lc], BLK);
  tube(F, fr, [-0.3 * Lc, 0.2 * Lc, 1.02 * Lc], [-0.33 * Lc, 0.2 * Lc, 1.15 * Lc], 0.02 * Lc, 0.01, look.accent, 4);
  return 0.6 * Lc;
}

function treeInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const Ht = hero.size ?? 3.5;
  const s = Ht / 3.5;
  const [bark, dark, leaf] = look.wear;
  // Root legs, a thick trunk, branch arms, the crown of leaves above.
  for (const o of [-1, 1]) tube(F, fr, [0, o * 0.25 * s, 1.1 * s], [0.1 * s, o * 0.45 * s, 0.08 * s], 0.22 * s, 0.28 * s, dark, 8);
  tube(F, fr, [0, 0, 0.9 * s], [-0.05 * s, 0, 2.6 * s], 0.42 * s, 0.36 * s, bark, 10);
  for (const o of [-1, 1]) {
    tube(F, fr, [0, o * 0.35 * s, 2.3 * s], [0.6 * s, o * 0.85 * s, 1.6 * s], 0.13 * s, 0.09 * s, bark, 6);
    tube(F, fr, [0.6 * s, o * 0.85 * s, 1.6 * s], [0.85 * s, o * 0.75 * s, 1.1 * s], 0.09 * s, 0.04 * s, dark, 5);
  }
  for (const [f, o, u, r] of [[-0.1, 0, 3.1, 0.65], [-0.2, -0.45, 2.85, 0.45], [-0.2, 0.45, 2.85, 0.45], [0.15, 0, 3.4, 0.4]] as const) blob(F, fr, [f * s, o * s, u * s], [r * s, r * s, r * 0.8 * s], leaf, 1, 6, 10);
  for (const o of [-1, 1]) blob(F, fr, [0.38 * s, o * 0.12 * s, 2.3 * s], [0.04 * s, 0.04 * s, 0.04 * s], look.accent);
  tube(k.team, fr, [0, 0, 1.7 * s], [0, 0, 1.85 * s], 0.44 * s, 0.44 * s, WHITE_SHADE, 12);
  return 0.8 * s;
}

function orbInto(k: Kit, hero: DotaHero): number {
  const F = k.fixed;
  const fr = LOCAL;
  const look = hero.look;
  const r = (hero.size ?? 0.9) / 2;
  const z = 1.2;
  // A glowing ball hovering, a halo round it, wavering tendrils.
  blob(F, fr, [0, 0, z], [r, r, r], look.wear[0], 1, 8, 14);
  blob(F, fr, [0, 0, z], [r * 1.35, r * 1.35, r * 1.35], look.wear[1], 0.4, 8, 14);
  ring(k.team, fr, 0, 0, z, r * 1.7, WHITE_SHADE, 1, 20, r * 0.95);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    tube(F, fr, [Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6, z - r * 0.6], [Math.cos(a + 0.6) * r * 1.4, Math.sin(a + 0.6) * r * 1.4, z - r * 2.2], r * 0.12, 0.01, look.accent, 4, 0.8);
  }
  return r * 1.8;
}
