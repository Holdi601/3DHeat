/**
 * What runs right after the engine's frame, in the same browser frame: the readouts and everything drawn over
 * the 3D view (labels, markers, other members' pointers, the time). Run on a frame clock of their own, they
 * came before or after the engine's frame by chance - a label drawn from the last frame's camera while the
 * scene moved on, a clock a frame off the figures - and moved at a tempo of their own. Run here, the scene,
 * the readouts and what is drawn over it change together: one clock, one camera, one frame.
 */
export const frameEnd = {
  subs: new Set<() => void>(),
  /** What moves the camera (following someone): right before the engine's frame, so the frame draws from there. */
  before: new Set<() => void>(),
  /** After every one of `subs`: what needs all of them first (the words over the view placed in one pass, `labelRoom.ts`). */
  late: new Set<() => void>(),
  /** An engine is drawing frames (its loop calls `run` after each). */
  live: 0,
  run(before = false): void {
    for (const f of before ? frameEnd.before : frameEnd.subs) {
      try {
        f();
      } catch (e) {
        console.error(e);
      }
    }
    if (!before)
      for (const f of frameEnd.late) {
        try {
          f();
        } catch (e) {
          console.error(e);
        }
      }
  },
};
