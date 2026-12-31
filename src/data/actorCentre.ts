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
 * Only a person's own rows: a shot's row is at the muzzle, an impact's where
 * it struck, a grenade's where it lay - places in the world, right already.
 */

/** The columns that make a table Ready or Not's, and the two read here. */
const RON = ['pawn', 'deathReason', 'fakeSurrender', 'kind', 'event'];
/** Half the height of the capsule, in the table's own unit (centimetres). */
export const RON_HALF_HEIGHT = 92;
const PEOPLE = /^(officer|suspect|civilian)$/i;
const WORLD_PLACES = /^(shot|shotTrace|impact|grenade|detonation)$/i;

interface Words {
  ids: Uint32Array;
  labels: readonly string[];
}

/** Whether a table with these columns gives people by the middle of their body. */
export const givesBodyCentre = (has: ReadonlySet<string>): boolean => RON.every((c) => has.has(c));

/** Lowers people's rows of `height` (the table's own up axis and unit) onto the ground; how many. */
export function standOnFeet(height: Float32Array, kind: Words, event: Words): number {
  const people = kind.labels.map((l) => PEOPLE.test(l));
  const elsewhere = event.labels.map((l) => WORLD_PLACES.test(l));
  let n = 0;
  for (let r = 0; r < height.length; r++) {
    if (!people[kind.ids[r]] || elsewhere[event.ids[r]]) continue;
    height[r] -= RON_HALF_HEIGHT;
    n++;
  }
  return n;
}
