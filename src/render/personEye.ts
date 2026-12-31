/**
 * Out of a person's eyes. The cockpit view's place and near plane were made for vehicles: half a metre over the
 * unit's point and everything within 8 m clipped away, which in a room is every wall. A person looks from eye
 * height over the floor, upright whichever way the head is turned, and only what touches the face is clipped.
 */

/** Eye height of a standing person over the floor, m. */
export const PERSON_EYE_M = 1.62;
/** What the person's view clips, m: the head it looks out of, short of a wall somebody stands against. */
export const PERSON_CLIP_M = 0.25;

/**
 * How far over the floor a recording's people points lie, m: 0 where they are the feet, about 0.9 where a game
 * records the body's middle; null with too few of them over a floor to say. `down(i)`: metres from the i-th
 * person's point to the floor under it, null where none is near.
 */
export function pointOverFloor(count: number, down: (i: number) => number | null): number | null {
  const seen: number[] = [];
  for (let i = 0; i < count; i++) {
    const h = down(i);
    if (h !== null && Number.isFinite(h)) seen.push(h);
  }
  if (seen.length < 3) return null;
  seen.sort((a, b) => a - b);
  const m = seen[seen.length >> 1];
  return m > 0.35 && m < 1.6 ? m : 0;
}

/** Eye height of somebody sitting, over their feet, m (`FigureReplay.aboard` places them by the feet). */
export const SEATED_EYE_M = 1.22;

/** Metres from a person's point up to the eyes. */
export const eyeOverPoint = (over: number | null, sits = false): number => (sits ? SEATED_EYE_M : PERSON_EYE_M - (over ?? 0));
