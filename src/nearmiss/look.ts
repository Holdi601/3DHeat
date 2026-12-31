/**
 * How each kind of near miss looks round a unit (Vehicles tab, `vehicle/scene.ts`) and in its legend
 * (`ui/nearmiss/MissLegend.tsx`): its own shape and its own colour, so a miss never reads as a hit (hits are flat
 * discs on the surface) and the kinds stay apart without colour vision. Colours from the Okabe-Ito set, which stays
 * distinct for the common kinds of colour blindness; the shape alone tells the kind as well.
 */

import type { MissKind } from './model';

export type MissShape = 'diamond' | 'up' | 'down' | 'ring' | 'cube';

export interface MissLook {
  shape: MissShape;
  rgb: readonly [number, number, number];
}

const hex = (h: number): readonly [number, number, number] => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

/** In the order the legend lists them. */
export const MISS_LOOK: Readonly<Record<MissKind, MissLook>> = {
  // Beside: a diamond in the air (an octahedron: the same from every side), sky blue.
  beside: { shape: 'diamond', rgb: hex(0x56b4e9) },
  // Over the unit: a pyramid pointing up, reddish purple.
  over: { shape: 'up', rgb: hex(0xcc79a7) },
  // Under it (a person's feet): a pyramid pointing down, blue.
  under: { shape: 'down', rgb: hex(0x0072b2) },
  // Short: a ring flat on the ground where the shell struck, orange.
  short: { shape: 'ring', rgb: hex(0xe69f00) },
  // Stopped by cover: a cube, yellow.
  cover: { shape: 'cube', rgb: hex(0xf0e442) },
};

export const MISS_KINDS = Object.keys(MISS_LOOK) as MissKind[];

export function missCss(kind: MissKind): string {
  const [r, g, b] = MISS_LOOK[kind].rgb;
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}
