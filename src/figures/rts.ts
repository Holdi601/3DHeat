/**
 * What a strategy game puts on the map, one shape per kind of thing: workers,
 * foot soldiers, casters, tanks, walkers, beasts, ships, and the buildings a
 * side grows. Plain shapes of the viewer's own that tell apart from above and
 * at three quarters, among hundreds; never a game's model or design. A table
 * names them in its `figure` column (`rts-tank`), so any strategy game's
 * reader can use them.
 *
 * Sizes are at two metres a map cell (docs/figures.md): a soldier fills most
 * of a cell, a small building two by two, a main one five by five. Most of
 * each is in the team's colour: whose it is matters before what it is.
 */

import { finish, newKit, type Template } from './kit';
import { blob, block, plate, ring, tube } from './parts';
import type { Rgb } from '../race/geometry';

const grey = (k: number): Rgb => [k, k, k];
const PALE = grey(0.92);
const LIGHT = grey(0.78);
const DARK: Rgb = [0.17, 0.18, 0.2];
const METAL: Rgb = [0.46, 0.48, 0.52];
const GLOW: Rgb = [0.6, 0.92, 1.0];
const SHELL: Rgb = [0.42, 0.33, 0.27];
const HORN: Rgb = [0.86, 0.8, 0.68];
const CRYSTAL: Rgb = [0.33, 0.66, 0.95];
const GAS: Rgb = [0.35, 0.8, 0.5];
const ROCK: Rgb = [0.45, 0.42, 0.38];

export const RTS_KINDS = [
  'worker', 'trooper', 'caster', 'orb', 'buggy', 'tank', 'walker', 'walker-small', 'mine', 'beast-small', 'beast', 'beast-large',
  'flyer-small', 'flyer', 'ship-small', 'ship', 'ship-large', 'boat', 'eye', 'larva', 'egg',
  'turret', 'supply', 'refinery', 'hall', 'tech', 'addon', 'base', 'tower', 'minerals', 'geyser', 'rocks', 'view',
] as const;
export type RtsKind = (typeof RTS_KINDS)[number];

export function buildRts(kind: RtsKind): Template {
  const k = newKit();
  const T = k.team;
  const F = k.fixed;
  const fr = k.fr;
  /** Legs from under a body out to the ground, in pairs along its length. */
  const legs = (at: number[], side: number, up: number, out: number, r: number, col: Rgb) => {
    for (const f of at)
      for (const s of [-1, 1]) {
        tube(F, fr, [f, s * side, up], [f * 1.25, s * (side + out * 0.7), up * 1.15], r, r * 0.8, col, 5);
        tube(F, fr, [f * 1.25, s * (side + out * 0.7), up * 1.15], [f * 1.4, s * (side + out), 0], r * 0.8, r * 0.4, col, 5);
      }
  };
  /** A flat swept wing on each side: `root` long at the body, `span` out to the tip. */
  const wings = (root: number, span: number, up: number, sweep: number, thick: number, col: Rgb) => {
    for (const s of [-1, 1]) plate(T, fr, [[root / 2, 0], [-sweep, s * span], [-sweep - root * 0.4, s * span], [-root / 2, 0]], up, thick, col);
  };
  switch (kind) {
    case 'worker':
      // A small squat digger: the cabin, two arms with claws forward.
      block(T, fr, [-0.1, 0, 0.7], 0.9, 0.9, 0.8, PALE);
      blob(F, fr, [0.2, 0, 1.1], [0.3, 0.3, 0.25], GLOW);
      for (const s of [-1, 1]) {
        tube(F, fr, [0.1, s * 0.55, 0.8], [0.85, s * 0.4, 0.45], 0.12, 0.08, METAL, 6);
        tube(F, fr, [-0.2, s * 0.35, 0.35], [-0.2, s * 0.35, 0], 0.2, 0.25, DARK, 6);
      }
      break;
    case 'trooper':
      // An armoured foot soldier: legs, broad shoulders, helmet, the rifle across the front.
      for (const s of [-1, 1]) {
        tube(F, fr, [0, s * 0.2, 0.8], [0, s * 0.25, 0], 0.16, 0.2, DARK, 6);
        blob(T, fr, [0, s * 0.5, 1.45], [0.28, 0.24, 0.26], PALE);
      }
      block(T, fr, [0, 0, 1.2], 0.55, 0.75, 0.8, PALE);
      blob(F, fr, [0.06, 0, 1.8], [0.2, 0.18, 0.22], METAL);
      tube(F, fr, [0.1, -0.35, 1.15], [1.1, -0.2, 1.2], 0.09, 0.05, DARK, 6);
      break;
    case 'caster':
      // A robed figure, wide at the hem, a light held over it.
      tube(T, fr, [0, 0, 0], [0, 0, 1.5], 0.65, 0.22, PALE, 10);
      blob(F, fr, [0, 0, 1.75], [0.22, 0.22, 0.26], LIGHT);
      for (const s of [-1, 1]) tube(F, fr, [0, s * 0.2, 1.4], [0.38, s * 0.12, 2.2], 0.07, 0.05, METAL, 5);
      blob(F, fr, [0.4, 0, 2.3], [0.2, 0.2, 0.2], GLOW);
      break;
    case 'orb':
      // A ball of light with two rings round it.
      blob(T, fr, [0, 0, 1.4], [0.8, 0.8, 0.8], PALE);
      blob(F, fr, [0.45, 0, 1.4], [0.45, 0.35, 0.35], GLOW);
      ring(F, fr, 0, 0, 1.4, 1.25, METAL, 1, 20, 1.0);
      break;
    case 'buggy':
      // A fast light vehicle: four wheels, a low open body, a gun on top.
      for (const f of [-0.8, 0.8]) for (const s of [-1, 1]) tube(F, fr, [f, s * 0.55, 0.4], [f, s * 0.85, 0.4], 0.4, 0.4, DARK, 10);
      block(T, fr, [0, 0, 0.75], 2.3, 1.0, 0.45, PALE);
      block(T, fr, [-0.4, 0, 1.15], 0.9, 0.8, 0.4, LIGHT);
      tube(F, fr, [-0.2, 0, 1.45], [1.1, 0, 1.4], 0.12, 0.08, DARK, 6);
      break;
    case 'tank':
      // Two tracks, a hull, a turret and a long barrel.
      for (const s of [-1, 1]) block(F, fr, [0, s * 0.95, 0.4], 3.2, 0.55, 0.8, DARK);
      block(T, fr, [0, 0, 0.8], 2.9, 1.5, 0.7, LIGHT);
      block(T, fr, [-0.2, 0, 1.45], 1.5, 1.2, 0.65, PALE);
      tube(F, fr, [0.5, 0, 1.5], [2.9, 0, 1.6], 0.17, 0.13, METAL, 8);
      break;
    case 'walker':
    case 'walker-small': {
      // A machine on legs: the small one two legs and a cabin, the large one four long legs and two guns.
      const L = kind === 'walker' ? 1 : 0.62;
      const up = 1.9 * L;
      if (kind === 'walker') legs([-0.7, 0.7], 0.6, up, 1.0, 0.18, METAL);
      else for (const s of [-1, 1]) tube(F, fr, [-0.1, s * 0.35, up], [0.15, s * 0.45, 0], 0.13, 0.16, METAL, 6);
      block(T, fr, [0, 0, up + 0.35 * L], 2.0 * L, 1.5 * L, 0.9 * L, PALE);
      blob(F, fr, [0.9 * L, 0, up + 0.45 * L], [0.35 * L, 0.4 * L, 0.3 * L], GLOW);
      for (const s of [-1, 1]) tube(F, fr, [0.2 * L, s * 0.95 * L, up + 0.4 * L], [1.8 * L, s * 0.95 * L, up + 0.35 * L], 0.18 * L, 0.12 * L, DARK, 6);
      break;
    }
    case 'mine':
      // Low on the ground: a dome with four short feet.
      legs([-0.3, 0.3], 0.3, 0.3, 0.55, 0.09, METAL);
      blob(T, fr, [0, 0, 0.3], [0.6, 0.6, 0.32], PALE);
      blob(F, fr, [0, 0, 0.6], [0.16, 0.16, 0.1], GLOW);
      break;
    case 'beast-small':
    case 'beast':
    case 'beast-large': {
      // A crawling beast, its back in the team's colour: small ones quick and flat, the largest with tusks.
      const L = kind === 'beast-small' ? 0.5 : kind === 'beast' ? 0.95 : 1.9;
      legs(kind === 'beast-large' ? [-1, 0, 1].map((v) => v * 0.6 * L) : [-0.5 * L, 0.5 * L], 0.4 * L, 0.55 * L, 0.65 * L, 0.11 * L, SHELL);
      blob(T, fr, [-0.1 * L, 0, 0.8 * L], [1.05 * L, 0.6 * L, 0.45 * L], PALE);
      blob(F, fr, [1.0 * L, 0, 0.75 * L], [0.42 * L, 0.32 * L, 0.3 * L], SHELL);
      tube(F, fr, [-1.0 * L, 0, 0.8 * L], [-1.7 * L, 0, 0.45 * L], 0.16 * L, 0.04 * L, SHELL, 5);
      for (const s of [-1, 1]) tube(F, fr, [1.1 * L, s * 0.25 * L, 0.7 * L], [1.75 * L, s * 0.2 * L, (kind === 'beast-large' ? 1.0 : 0.5) * L], 0.1 * L, 0.02 * L, HORN, 5);
      break;
    }
    case 'flyer-small':
    case 'flyer': {
      // A living flier: a soft body, two wings, or for the large one a balloon with feelers under it.
      const L = kind === 'flyer' ? 1.5 : 0.8;
      blob(T, fr, [0, 0, 0], [1.0 * L, 0.7 * L, 0.55 * L], PALE);
      blob(F, fr, [0.95 * L, 0, -0.1 * L], [0.35 * L, 0.3 * L, 0.28 * L], SHELL);
      if (kind === 'flyer') for (const f of [-0.5, 0, 0.5]) for (const s of [-1, 1]) tube(F, fr, [f * L, s * 0.3 * L, -0.4 * L], [f * L * 1.2, s * 0.4 * L, -1.1 * L], 0.08 * L, 0.02 * L, SHELL, 4);
      else wings(1.3, 1.6, 0.1, 0.3, 0.08, LIGHT);
      break;
    }
    case 'ship-small':
      // A fighter: a pointed body, swept wings, two engines.
      blob(T, fr, [0, 0, 0], [1.5, 0.38, 0.32], PALE);
      wings(1.6, 1.6, 0, 0.7, 0.12, LIGHT);
      blob(F, fr, [0.65, 0, 0.2], [0.35, 0.2, 0.18], GLOW);
      for (const s of [-1, 1]) tube(F, fr, [-1.4, s * 0.45, 0], [-0.5, s * 0.45, 0], 0.22, 0.2, DARK, 8);
      break;
    case 'ship':
      // A transport: a thick hull with four engine pods.
      block(T, fr, [0, 0, 0], 3.0, 1.5, 1.1, PALE);
      blob(F, fr, [1.5, 0, 0.1], [0.55, 0.6, 0.4], GLOW);
      for (const f of [-1.0, 0.9]) for (const s of [-1, 1]) tube(F, fr, [f - 0.5, s * 1.1, 0.1], [f + 0.5, s * 1.1, 0.1], 0.36, 0.3, DARK, 8);
      break;
    case 'ship-large':
      // A capital ship: a long hull with a hammer bow, a bridge and engines.
      block(T, fr, [-0.4, 0, 0], 5.2, 1.4, 1.1, PALE);
      block(T, fr, [2.7, 0, 0], 1.3, 2.4, 0.9, LIGHT);
      block(T, fr, [-1.6, 0, 0.9], 1.6, 0.9, 0.8, LIGHT);
      blob(F, fr, [-0.75, 0, 1.0], [0.25, 0.35, 0.2], GLOW);
      for (const s of [-1, 1]) tube(F, fr, [-3.7, s * 0.8, 0], [-2.0, s * 0.8, 0], 0.5, 0.45, DARK, 8);
      break;
    case 'boat':
      // On the water: a hull with a pointed bow, a bridge and one gun ahead of it.
      plate(T, fr, [[3.2, 0], [1.4, 0.95], [-2.6, 0.85], [-2.6, -0.85], [1.4, -0.95]], 0.55, 1.1, PALE);
      block(T, fr, [-0.7, 0, 1.45], 1.7, 1.1, 0.9, LIGHT);
      block(F, fr, [0.0, 0, 1.6], 0.35, 0.95, 0.3, GLOW);
      tube(F, fr, [1.3, 0, 1.0], [1.3, 0, 1.45], 0.45, 0.4, DARK, 8);
      tube(F, fr, [1.4, 0, 1.35], [2.5, 0, 1.45], 0.12, 0.1, METAL, 6);
      break;
    case 'eye':
      // Something that only watches: a small ball with one large eye.
      blob(T, fr, [0, 0, 0], [0.7, 0.7, 0.6], PALE);
      blob(F, fr, [0.5, 0, 0], [0.32, 0.36, 0.36], GLOW);
      break;
    case 'larva':
      for (let i = 0; i < 3; i++) blob(i ? F : T, fr, [0.3 - i * 0.35, 0, 0.18], [0.24, 0.2 - i * 0.03, 0.18 - i * 0.03], i ? SHELL : PALE);
      break;
    case 'egg':
      blob(T, fr, [0, 0, 0.72], [0.6, 0.55, 0.75], PALE);
      ring(F, fr, 0, 0, 0.1, 0.9, SHELL, 1, 14, 0.4);
      break;
    case 'turret':
      // A defence: a round foot, a head, two barrels.
      tube(F, fr, [0, 0, 0], [0, 0, 1.0], 1.5, 1.1, DARK, 10);
      block(T, fr, [0, 0, 1.6], 1.5, 1.5, 1.1, PALE);
      for (const s of [-1, 1]) tube(F, fr, [0.6, s * 0.4, 1.7], [2.1, s * 0.4, 2.0], 0.17, 0.13, METAL, 6);
      break;
    case 'supply':
      // Two cells square and low.
      block(T, fr, [0, 0, 0.65], 3.6, 3.6, 1.3, PALE);
      block(F, fr, [0, 0, 1.45], 2.2, 2.2, 0.3, METAL);
      break;
    case 'refinery':
      // Three cells: tanks with a pipe between them, green light on top.
      block(T, fr, [0, 0, 0.4], 5.4, 5.4, 0.8, LIGHT);
      for (const s of [-1, 1]) {
        tube(T, fr, [0, s * 1.4, 0.8], [0, s * 1.4, 2.9], 1.0, 0.9, PALE, 12);
        blob(F, fr, [0, s * 1.4, 3.0], [0.7, 0.7, 0.35], GAS);
      }
      tube(F, fr, [0, -1.4, 1.8], [0, 1.4, 1.8], 0.3, 0.3, METAL, 6);
      break;
    case 'hall':
      // Where units are made: three cells, a pitched hall with a wide door in front.
      block(T, fr, [0, 0, 1.4], 5.4, 5.4, 2.8, PALE);
      block(T, fr, [-0.4, 0, 3.2], 4.0, 3.2, 0.8, LIGHT);
      block(F, fr, [2.65, 0, 1.0], 0.3, 2.8, 2.0, DARK);
      break;
    case 'tech':
      // Where things are found out: a base with a dome and a mast.
      block(T, fr, [0, 0, 0.7], 4.6, 4.6, 1.4, PALE);
      blob(T, fr, [0, 0, 1.4], [1.6, 1.6, 1.4], LIGHT);
      tube(F, fr, [-1.5, 1.5, 1.4], [-1.5, 1.5, 4.0], 0.12, 0.06, METAL, 6);
      blob(F, fr, [-1.5, 1.5, 4.1], [0.25, 0.25, 0.25], GLOW);
      break;
    case 'addon':
      block(T, fr, [0, 0, 0.7], 3.4, 3.4, 1.4, LIGHT);
      tube(F, fr, [0, 0, 1.4], [0, 0, 2.2], 0.8, 0.6, METAL, 8);
      break;
    case 'base':
      // The heart of a base: five cells across, three steps high, a light on top.
      tube(T, fr, [0, 0, 0], [0, 0, 1.6], 4.8, 4.5, LIGHT, 16);
      tube(T, fr, [0, 0, 1.6], [0, 0, 3.2], 3.5, 3.1, PALE, 16);
      tube(F, fr, [0, 0, 3.2], [0, 0, 4.0], 1.8, 1.4, METAL, 12);
      blob(F, fr, [0, 0, 4.2], [0.9, 0.9, 0.5], GLOW);
      break;
    case 'tower':
      // A watchtower nobody owns until somebody stands by it.
      tube(F, fr, [0, 0, 0], [0, 0, 3.6], 1.0, 0.6, METAL, 8);
      blob(T, fr, [0, 0, 4.2], [0.9, 0.9, 0.9], PALE);
      break;
    case 'minerals':
      // A field of crystals, two cells by one.
      for (const [f, s, h, r] of [[0, -1.2, 1.5, 0.45], [0.2, -0.2, 2.1, 0.5], [-0.1, 0.8, 1.7, 0.45], [0.1, 1.6, 1.0, 0.35]] as const)
        tube(F, fr, [f, s, 0.06], [f + 0.2, s + 0.15, h], r, 0.05, CRYSTAL, 6);
      break;
    case 'geyser':
      tube(F, fr, [0, 0, 0], [0, 0, 1.0], 2.7, 1.5, ROCK, 12);
      blob(F, fr, [0, 0, 1.0], [1.1, 1.1, 0.35], GAS);
      break;
    case 'rocks':
      for (const [f, s, r] of [[0, 0, 1.4], [1.1, 0.9, 0.9], [-1.0, 0.8, 1.0], [0.3, -1.2, 0.8]] as const) blob(F, fr, [f, s, r * 0.58], [r, r * 0.9, r * 0.6], ROCK);
      break;
    case 'view': {
      // What a player looks at: the outline of the screen on the ground, wider at the far edge.
      const [near, far, back, front] = [18, 25, -11, 15];
      const line = (a: [number, number], b: [number, number]) => tube(T, fr, [a[0], a[1], 0.6], [b[0], b[1], 0.6], 0.28, 0.28, PALE, 4);
      line([back, -near], [back, near]);
      line([front, -far], [front, far]);
      line([back, -near], [front, -far]);
      line([back, near], [front, far]);
      break;
    }
  }
  const floats = kind === 'flyer' || kind === 'flyer-small' || kind.startsWith('ship') || kind === 'eye';
  return finish(k, floats ? 'centre' : 'ground');
}
