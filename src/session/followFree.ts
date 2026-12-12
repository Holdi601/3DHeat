/**
 * Following someone's camera is a choice, never a lock (user test 2026-12-12, S5: a colleague's camera stuck to the
 * host's and could not move). ANY camera input of the person's own - a fly key, a drag that moves, the wheel, a touch,
 * a double click, the pad - takes the camera back: the follow lets go at once (`FollowDriver` in `SessionLayer.tsx`).
 * So do "Free camera" on the follow bar and `Esc`. Nobody can make it otherwise: the host's "follow me" is a request,
 * and what the session shares never moves a camera (the unit or car someone follows travels with their camera,
 * `followLive.ts`, and only a member who follows that camera takes it up, on its own engine).
 *
 * Until 2026-12-12 only a move of more than a centimetre within 600 ms of an input counted, turning only "looked
 * around", and a member following the host while the host followed a unit in the replay could not break free at
 * all (the unit follow placed the camera, so the check never ran) - and with view sync the host's unit follow
 * locked every member's camera to that unit, followers or not.
 */

/** Whether the hand moved the camera (`cameraHandAt()` in `render/camera.ts`) since the follow began (`since`). */
export function handTookCamera(since: number, handAt: number): boolean {
  return Number.isFinite(handAt) && handAt > since;
}

/** Whether a key press frees the camera from a follow (besides any camera input): `Esc`, no modifier. */
export function freesCamera(e: { key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }): boolean {
  return e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey;
}
