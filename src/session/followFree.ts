/**
 * Following someone's camera is a choice, never a lock (user test 2026-12-12: a colleague's camera stuck to the
 * host's and could not move). Turning the camera only looks around from where the leader is; moving it - the fly
 * keys, the wheel's zoom, a pan, a double click's glide, the pad - is the person taking their camera back, and the
 * follow lets go at once (`FollowDriver` in `SessionLayer.tsx`).
 */

type V3 = { x: number; y: number; z: number };

export interface FollowSet {
  /** Where the follow put the camera last frame. */
  position: V3;
  /** A parallel view's height then (0 in perspective). */
  orthoHeight: number;
}

/** How long after the person's own input a move of the camera counts as theirs, ms. */
export const INPUT_WINDOW_MS = 600;

/**
 * Whether the person moved the camera away from where the follow put it: it moved (more than rounding, a
 * centimetre or a ten-thousandth of how far out it is) or a parallel view zoomed (over 1 %), and they touched a
 * camera input just now (`inputAt`, `cameraInputAt()`), so a load framing the data or a caster's move does not.
 */
export function brokeFree(set: FollowSet | null, now: FollowSet, inputAt: number, at: number): boolean {
  if (!set || !(at - inputAt <= INPUT_WINDOW_MS)) return false;
  const d = Math.hypot(now.position.x - set.position.x, now.position.y - set.position.y, now.position.z - set.position.z);
  const scale = Math.max(1, Math.hypot(now.position.x, now.position.y, now.position.z));
  const moved = d > Math.max(0.01, 1e-4 * scale);
  const zoomed = set.orthoHeight > 0 && now.orthoHeight > 0 && Math.abs(now.orthoHeight / set.orthoHeight - 1) > 0.01;
  return moved || zoomed;
}
