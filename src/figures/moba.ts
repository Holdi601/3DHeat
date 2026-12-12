/**
 * The non-hero units of the hero arena games (Dota 2, Deadlock): lane
 * soldiers, the defences and buildings each side guards, the jungle's
 * creatures, the bosses, wards and couriers. Generic shapes of the viewer's
 * own that say what a thing is from above and from three-quarters at replay
 * distance (a tower, a barracks, a four-legged beast, an eye on a stick),
 * never a game's model or design. People are the hero figures' persons
 * (`deadlockHeroes.ts`) in plain kit.
 *
 * Sizes are what the thing is in the game's world at a person's scale (a
 * soldier 1.8 m, a lane tower about four storeys); the converters' tables say
 * their units, so these stand at the right size beside the heroes.
 */

import { finish, newKit, type Template } from './kit';
import { blob, block, ring, tube } from './parts';
import { buildHero, type HeroLook } from './deadlockHeroes';
import type { Rgb } from '../race/geometry';

export type MobaKind =
  | 'trooper'
  | 'creep-melee'
  | 'creep-ranged'
  | 'creep-siege'
  | 'giant'
  | 'patron'
  | 'creature'
  | 'critter'
  | 'boss'
  | 'tower'
  | 'sentry'
  | 'barracks'
  | 'shrine'
  | 'ancient'
  | 'ward'
  | 'courier'
  | 'vault'
  | 'effigy'
  | 'shop'
  | 'hall-of-fame'
  | 'poogie';

const grey = (k: number): Rgb => [k, k, k];
const STONE: Rgb = [0.55, 0.56, 0.6];
const DSTONE: Rgb = [0.36, 0.37, 0.4];
const WOOD: Rgb = [0.5, 0.34, 0.2];
const HIDE: Rgb = [0.45, 0.36, 0.28];
const DHIDE: Rgb = [0.3, 0.24, 0.18];
const HORN: Rgb = [0.85, 0.8, 0.68];
const GLOW: Rgb = [0.55, 0.9, 1.0];
const EYE: Rgb = [1.0, 0.85, 0.2];
const METAL: Rgb = [0.42, 0.44, 0.47];
const DARK: Rgb = [0.16, 0.16, 0.18];
const MARBLE: Rgb = [0.8, 0.78, 0.72];
const GOLD: Rgb = [0.85, 0.66, 0.2];
const CLOTH: Rgb = [0.75, 0.7, 0.55];
const PINK: Rgb = [0.93, 0.66, 0.62];

/** The people: a hero figure's person in plain kit. */
const PEOPLE: Partial<Record<MobaKind, HeroLook>> = {
  // An armoured lane soldier with a rifle (Deadlock's troopers).
  trooper: { wear: [grey(0.5), grey(0.3), grey(0.2)], height: 1.85, bulk: 1.1, head: 'helmet', carry: 'rifle', tint: grey(0.4), accent: GLOW },
  // A sword-and-shield foot soldier (Dota's melee creeps).
  'creep-melee': { wear: [[0.5, 0.42, 0.3], DHIDE, METAL], height: 1.75, bulk: 1.15, head: 'helmet', hand: 'shield', carry: 'none', tint: METAL, accent: grey(0.8) },
  // A hooded caster with a staff (Dota's ranged creeps).
  'creep-ranged': { wear: [[0.35, 0.3, 0.45], DHIDE, grey(0.3)], height: 1.7, bulk: 0.9, head: 'hood', hand: 'staff', carry: 'none', tint: [0.3, 0.25, 0.4], accent: GLOW },
  // A giant armoured warden with a shield, three times a person (Deadlock's Guardians and Base Guardians).
  giant: { wear: [STONE, DSTONE, METAL], height: 5.5, bulk: 1.6, head: 'helmet', hand: 'shield', back: 'cape', carry: 'none', tint: DSTONE, accent: GLOW },
  // The towering crowned figure each base guards to the end (Deadlock's Patron).
  patron: { wear: [[0.85, 0.82, 0.7], STONE, [0.85, 0.66, 0.2]], height: 9, bulk: 1.4, head: 'crown', back: 'wings', hand: 'glow', carry: 'none', tint: [0.85, 0.66, 0.2], accent: GLOW },
};

export function buildMoba(kind: MobaKind): Template {
  const person = PEOPLE[kind];
  if (person) return buildHero(person);
  const k = newKit();
  const T = k.team;
  const F = k.fixed;
  const fr = k.fr;
  switch (kind) {
    case 'creep-siege': {
      // A siege catapult on four wheels: the low cart, the throwing arm raised over it, the bucket at its end.
      for (const f of [-0.9, 0.9]) for (const s of [-0.75, 0.75]) tube(F, fr, [f, s - 0.08, 0.4], [f, s + 0.08, 0.4], 0.4, 0.4, DHIDE, 10);
      block(T, fr, [0, 0, 0.6], 2.6, 1.3, 0.3, WOOD);
      block(F, fr, [-0.2, 0, 1.1], 0.3, 0.9, 0.8, WOOD);
      tube(F, fr, [-0.2, 0, 1.4], [1.0, 0, 2.6], 0.08, 0.06, DHIDE, 6);
      blob(F, fr, [1.05, 0, 2.7], [0.25, 0.25, 0.15], DARK);
      break;
    }
    case 'creature':
    case 'critter':
    case 'boss':
    case 'courier': {
      // A four-legged beast: body, legs, the head forward and low, a tail. The boss is huge and horned, the
      // courier a small winged runner, the critter a small crawler.
      const L = kind === 'boss' ? 5.5 : kind === 'critter' ? 0.8 : kind === 'courier' ? 1.2 : 1.8;
      const leg = L * (kind === 'critter' ? 0.12 : 0.3);
      const bodyH = L * (kind === 'critter' ? 0.12 : 0.18);
      const up = leg + bodyH;
      const hide = kind === 'boss' ? DHIDE : HIDE;
      blob(T, fr, [0, 0, up], [L * 0.38, L * 0.2, bodyH], hide);
      for (const f of [-0.25, 0.25]) for (const s of [-1, 1]) tube(F, fr, [f * L, s * L * 0.14, up - bodyH * 0.4], [f * L * 1.05, s * L * 0.16, 0], L * 0.05, L * 0.04, DHIDE, 6);
      if (kind === 'critter') for (const s of [-1, 1]) tube(F, fr, [0, s * L * 0.15, up - bodyH * 0.3], [0, s * L * 0.3, 0], L * 0.03, L * 0.02, DHIDE, 4);
      const head: [number, number, number] = [L * 0.45, 0, up + bodyH * 0.4];
      blob(F, fr, head, [L * 0.14, L * 0.1, L * 0.1], hide);
      for (const s of [-1, 1]) blob(F, fr, [head[0] + L * 0.1, s * L * 0.05, head[2] + L * 0.03], [L * 0.02, L * 0.02, L * 0.02], EYE);
      tube(F, fr, [-L * 0.36, 0, up], [-L * 0.55, 0, up - bodyH], L * 0.04, L * 0.01, hide, 5);
      if (kind === 'boss') {
        // Horns sweeping up and back, a ridge of spikes along the back.
        for (const s of [-1, 1]) tube(F, fr, [head[0], s * L * 0.07, head[2] + L * 0.06], [head[0] - L * 0.12, s * L * 0.14, head[2] + L * 0.25], L * 0.03, L * 0.008, HORN, 6);
        for (let i = 0; i < 4; i++) tube(F, fr, [L * (0.2 - i * 0.14), 0, up + bodyH * 0.9], [L * (0.15 - i * 0.14), 0, up + bodyH * 1.5], L * 0.03, 0.01, HORN, 4);
      }
      if (kind === 'courier') for (const s of [-1, 1]) block(F, fr, [0, s * L * 0.35, up + bodyH * 0.8], L * 0.35, L * 0.4, 0.02, grey(0.85));
      break;
    }
    case 'tower': {
      // A lane tower about four storeys high: the stepped stone plinth, the square shaft, the glowing crown on top.
      block(F, fr, [0, 0, 0.5], 4.0, 4.0, 1.0, DSTONE);
      block(T, fr, [0, 0, 4.5], 2.4, 2.4, 7.0, STONE);
      block(F, fr, [0, 0, 8.4], 3.2, 3.2, 0.8, DSTONE);
      blob(T, fr, [0, 0, 9.6], [0.9, 0.9, 1.2], GLOW);
      break;
    }
    case 'sentry': {
      // A gun turret on a squat pillar, as a base's sentries are: the pillar, the turret's box, its barrel.
      tube(F, fr, [0, 0, 0], [0, 0, 1.6], 0.6, 0.45, DSTONE, 10);
      block(T, fr, [0.1, 0, 1.95], 1.1, 0.9, 0.7, METAL);
      tube(F, fr, [0.6, 0, 2.0], [1.6, 0, 2.0], 0.1, 0.1, DARK, 6);
      break;
    }
    case 'barracks': {
      // A long low hall with a pitched roof, two pylons at its door.
      block(T, fr, [0, 0, 2.0], 9.0, 6.0, 4.0, STONE);
      block(F, fr, [0, 0, 4.6], 9.4, 4.0, 1.2, DSTONE);
      block(F, fr, [0, 0, 5.4], 9.4, 2.0, 0.6, DSTONE);
      for (const s of [-1.8, 1.8]) {
        tube(F, fr, [5.2, s, 0], [5.2, s, 5.5], 0.35, 0.25, DSTONE, 8);
        blob(T, fr, [5.2, s, 5.8], [0.35, 0.35, 0.35], GLOW);
      }
      break;
    }
    case 'shrine': {
      // A tall stone obelisk on a round base with a light at the top.
      tube(F, fr, [0, 0, 0], [0, 0, 0.8], 2.6, 2.4, DSTONE, 16);
      block(T, fr, [0, 0, 4.3], 1.6, 1.6, 7.0, STONE);
      blob(T, fr, [0, 0, 8.4], [0.7, 0.7, 1.0], GLOW);
      break;
    }
    case 'ancient': {
      // The great core each side defends: a wide round plinth, a ring of pillars, the big crystal in the middle.
      tube(F, fr, [0, 0, 0], [0, 0, 1.5], 9.0, 8.5, DSTONE, 20);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        tube(F, fr, [Math.cos(a) * 7, Math.sin(a) * 7, 1.5], [Math.cos(a) * 7, Math.sin(a) * 7, 7], 0.6, 0.45, STONE, 8);
      }
      blob(T, fr, [0, 0, 7.5], [3.2, 3.2, 6.0], GLOW);
      break;
    }
    case 'ward': {
      // An eye on a stick: a thin pole a little over a metre high, a lantern eye at its top.
      tube(F, fr, [0, 0, 0], [0, 0, 1.2], 0.04, 0.03, WOOD, 6);
      blob(T, fr, [0, 0, 1.35], [0.16, 0.16, 0.16], grey(0.8));
      blob(F, fr, [0.13, 0, 1.36], [0.05, 0.08, 0.08], EYE);
      ring(T, fr, 0, 0, 0.015, 0.45, grey(0.95), 1, 16, 0.37);
      break;
    }
    case 'vault': {
      // A big box machine with a slot and a lever (Deadlock's Sinner's Sacrifice).
      block(T, fr, [0, 0, 1.1], 1.4, 1.4, 2.2, [0.55, 0.15, 0.15]);
      block(F, fr, [0.72, 0, 1.4], 0.06, 0.8, 0.5, EYE);
      tube(F, fr, [0, 0.72, 1.4], [0.3, 0.95, 2.0], 0.05, 0.05, METAL, 5);
      blob(F, fr, [0.3, 0.95, 2.05], [0.1, 0.1, 0.1], DARK);
      break;
    }
    case 'effigy': {
      // A hero's statue on a stepped stone plinth (Dota's effigy buildings: the filler buildings of each base, a player's
      // effigy standing on them): a standing figure, one arm raised with a blade. Estimate: about 5 m to the blade's tip.
      block(F, fr, [0, 0, 0.3], 3.2, 3.2, 0.6, DSTONE);
      block(T, fr, [0, 0, 0.9], 2.6, 2.6, 0.6, STONE);
      for (const s of [-1, 1]) tube(F, fr, [0, s * 0.22, 1.2], [0, s * 0.18, 2.5], 0.17, 0.15, MARBLE, 8);
      blob(F, fr, [0, 0, 3.0], [0.3, 0.45, 0.6], MARBLE);
      blob(F, fr, [0, 0, 3.85], [0.22, 0.22, 0.26], MARBLE);
      // The arms from the shoulders: one down at the side, one raised with the blade.
      for (const sd of [-1, 1]) blob(F, fr, [0, sd * 0.32, 3.35], [0.15, 0.15, 0.15], MARBLE);
      tube(F, fr, [0, -0.36, 3.35], [0.06, -0.5, 2.55], 0.11, 0.09, MARBLE, 6);
      tube(F, fr, [0, 0.36, 3.35], [0.15, 0.62, 4.15], 0.11, 0.09, MARBLE, 6);
      tube(F, fr, [0.15, 0.63, 4.05], [0.3, 0.8, 5.2], 0.06, 0.03, MARBLE, 6);
      break;
    }
    case 'shop': {
      // A shopkeeper's market stall: the counter in front, crates behind it, four posts and a cloth awning over all.
      // Estimate: 3.2 x 3.0 m, 2.6 m high.
      block(F, fr, [0.9, 0, 0.5], 0.7, 2.6, 1.0, WOOD);
      for (const s of [-0.7, 0, 0.7]) blob(F, fr, [0.9, s, 1.15], [0.15, 0.15, 0.15], [0.6, 0.3, 0.2]);
      for (const s of [-0.7, 0.7]) block(F, fr, [-0.8, s, 0.35], 0.7, 0.7, 0.7, DHIDE);
      for (const f of [-1.4, 1.4]) for (const s of [-1.35, 1.35]) tube(F, fr, [f, s, 0], [f, s, 2.5], 0.06, 0.06, WOOD, 6);
      block(T, fr, [0, 0, 2.55], 3.2, 3.0, 0.1, CLOTH);
      break;
    }
    case 'hall-of-fame': {
      // A monument to past champions: a round stepped plinth, a square column and a great round trophy shield on top,
      // its face to the front. Estimate: about 4.5 m high.
      tube(F, fr, [0, 0, 0], [0, 0, 0.6], 1.7, 1.6, DSTONE, 16);
      block(T, fr, [0, 0, 1.8], 1.0, 1.0, 2.4, STONE);
      tube(F, fr, [-0.08, 0, 3.75], [0.08, 0, 3.75], 0.75, 0.75, GOLD, 20);
      blob(F, fr, [0.1, 0, 3.75], [0.05, 0.3, 0.3], GLOW);
      break;
    }
    case 'poogie': {
      // A small pet pig in a little vest that waits at its owner's base: the round body on four short legs, the head
      // forward with its snout and ears, a curl of tail. Estimate: 0.7 m long, 0.6 m to the ears.
      blob(F, fr, [0, 0, 0.33], [0.3, 0.2, 0.18], PINK);
      blob(T, fr, [-0.02, 0, 0.36], [0.16, 0.21, 0.17], CLOTH);
      for (const f of [-0.17, 0.17]) for (const s of [-1, 1]) tube(F, fr, [f, s * 0.11, 0.22], [f, s * 0.11, 0], 0.045, 0.04, PINK, 6);
      blob(F, fr, [0.32, 0, 0.42], [0.13, 0.13, 0.12], PINK);
      tube(F, fr, [0.42, 0, 0.4], [0.48, 0, 0.39], 0.06, 0.06, [0.85, 0.5, 0.5], 8);
      for (const s of [-1, 1]) {
        block(F, fr, [0.3, s * 0.09, 0.56], 0.04, 0.08, 0.08, PINK);
        blob(F, fr, [0.42, s * 0.05, 0.47], [0.015, 0.015, 0.015], DARK);
      }
      tube(F, fr, [-0.29, 0, 0.38], [-0.36, 0, 0.45], 0.02, 0.012, PINK, 4);
      break;
    }
    default:
      break;
  }
  return finish(k, 'ground');
}
