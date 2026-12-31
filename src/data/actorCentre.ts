/**
 * People whose table gives the middle of their body, put on their feet.
 *
 * Unreal sends an actor's place, which for a person is the middle of the
 * capsule they move in, not the ground under them. Ready or Not's tables
 * (`heat3d-ron`) keep that number: a person near a door is 92 cm above the
 * door's foot, standing, crouched, lying or dead alike. Everything here
 * (figures, rings, heat, hit marks) takes a person's place as the ground
 * they stand on, as the other games' tables give it.
 *
 * The table says itself which it is (`people` in its `heat3d` hints, `MappingHints`); Ready or Not's tables without
 * that word all give the middle.
 *
 * Only a person's own rows: a shot's row is at the muzzle, an impact's where
 * it struck, a grenade's where it lay - places in the world, right already.
 */

import type { MappingHints } from './automap';

/** The columns that make a table Ready or Not's, and the two read here. */
const RON = ['pawn', 'deathReason', 'fakeSurrender', 'kind', 'event'];
/** Half the height of the capsule, in the table's own unit (centimetres), where the table does not say. */
export const RON_HALF_HEIGHT = 92;
const PEOPLE = /^(officer|suspect|civilian)$/i;
const WORLD_PLACES = /^(shot|shotTrace|impact|grenade|detonation)$/i;

interface Words {
  ids: Uint32Array;
  labels: readonly string[];
}

/**
 * How far over their feet a table with these columns and hints gives people, in its own unit: 0 where it gives the
 * feet, or is another game's.
 */
export function bodyCentre(has: ReadonlySet<string>, hints: MappingHints | null): number {
  if (!RON.every((c) => has.has(c))) return 0;
  const said = hints?.people;
  if (said?.origin === 'feet') return 0;
  const half = said?.origin === 'centre' ? said.halfHeight : undefined;
  return typeof half === 'number' && half > 0 && Number.isFinite(half) ? half : RON_HALF_HEIGHT;
}

/** Whether a row of this kind and event is a person's own place, not a place in the world. */
export const ownPlace = (kind: string, event: string) => PEOPLE.test(kind) && !WORLD_PLACES.test(event);

/** Lowers people's rows of `height` (the table's own up axis and unit) by `half` onto the ground; how many. */
export function standOnFeet(height: Float32Array, kind: Words, event: Words, half: number): number {
  const people = kind.labels.map((l) => PEOPLE.test(l));
  const elsewhere = event.labels.map((l) => WORLD_PLACES.test(l));
  let n = 0;
  for (let r = 0; r < height.length; r++) {
    if (!people[kind.ids[r]] || elsewhere[event.ids[r]]) continue;
    height[r] -= half;
    n++;
  }
  return n;
}
