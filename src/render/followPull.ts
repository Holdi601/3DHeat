/**
 * The follow camera pulled in front of a wall: while a wall, a floor or a ceiling stands between the unit followed
 * and where the camera would be, the camera comes in to just this side of it, and goes back out once the line is
 * clear. The distance glides on a critically damped spring, quickly in and gently out, so the view never jumps; the
 * follow cut (`followCut.ts`) still opens whatever is left in the way while it glides, and where the level has no
 * surface to ask (a map image, an index still being built) it is all there is.
 *
 * The line is asked of the level's surface on the processor (`Inspector.firstSolid`: the click index, built in idle
 * time after the level loads), one segment a frame, a few dozen triangles near the unit: nothing is read back from
 * the graphics card.
 */

/** Metres (times the unit's drawn size) this side of the surface met: the near plane and the camera's own width. */
export const PULL_MARGIN_M = 0.25;
/**
 * Never nearer than this many metres (times the size): nearer, the person's back filled the whole picture (a wall right
 * behind them in a doorway, 2026-12-31); the follow cut opens the rest of the wall between.
 */
export const PULL_MIN_M = 1.4;
/** The line starts this many metres (times the size) above where the unit stands: its chest, not the floor under it. */
export const PULL_LIFT_M = 0.9;
/**
 * The point the follow camera turns about, metres (times the size) above where the unit stands: a person's upper
 * chest, so a camera pulled in close by a wall stays behind the shoulder rather than sinking to the knees; the middle
 * of anything else.
 */
export const FOLLOW_PIVOT_M: Record<string, number> = { person: 1.2 };

/**
 * Where the follow camera is: `back` from the pivot (`pivotUp` above the unit's feet along the view's up, `up` its
 * sign) along the way out `dir` (unit length), into `out` as x, y, z.
 */
export function followEye(feet: ArrayLike<number>, pivotUp: number, up: number, dir: ArrayLike<number>, back: number, out: number[] | Float64Array): void {
  out[0] = feet[0] + dir[0] * back;
  out[1] = feet[1] + (up < 0 ? -1 : 1) * pivotUp + dir[1] * back;
  out[2] = feet[2] + dir[2] * back;
}

/** The follow camera's pivot height for a unit of this shape (`objectType.ts` ObjectShape), metres at true size. */
export function followPivotM(shape: string): number {
  return FOLLOW_PIVOT_M[shape] ?? PULL_LIFT_M;
}
/** The spring's rate, 1/s: coming in (a wall appeared, so quick) and going back out (gentle). */
export const PULL_IN_RATE = 14;
export const PULL_OUT_RATE = 3;

/**
 * How far from the unit the camera may be: `want` its distance as set, `hit` how far along the line from the unit to
 * there the first surface lies (0..1; null: nothing in the way, or nothing to ask), `scale` data units a metre times
 * the unit's drawn size.
 */
export function clearDistance(hit: number | null, want: number, scale: number): number {
  if (hit === null || !Number.isFinite(hit) || hit >= 1) return want;
  const s = scale > 0 ? scale : 1;
  return Math.min(want, Math.max(PULL_MIN_M * s, Math.max(0, hit) * want - PULL_MARGIN_M * s));
}

/**
 * The camera's distance over the frames: a critically damped spring toward the clear distance. Each step is the
 * spring's exact solution over `dt`, so a long frame neither overshoots nor glides differently from many short ones.
 */
export class FollowPull {
  /** The distance now; NaN before the first step. */
  dist = NaN;
  /** Its rate of change, units a second. */
  private vel = 0;
  /** The distance asked for at the last step. */
  private want = NaN;

  /** The distance this frame toward `clear` (at most `want`); `jump`: a new unit, or the first frame - there at once. */
  step(want: number, clear: number, dt: number, jump = false): number {
    const target = Math.min(want, clear);
    // Not pulled in and the line still clear: the distance follows the wheel at once, as it did before.
    const free = !(this.dist < this.want - 1e-6 * Math.max(1, this.want)) && clear >= want;
    if (jump || !Number.isFinite(this.dist) || !(dt > 0) || free) {
      this.dist = target;
      this.vel = 0;
      this.want = want;
      return this.dist;
    }
    this.want = want;
    const w = target < this.dist ? PULL_IN_RATE : PULL_OUT_RATE;
    const x0 = this.dist - target;
    const c = this.vel + w * x0;
    const e = Math.exp(-w * dt);
    this.dist = target + (x0 + c * dt) * e;
    this.vel = (this.vel - w * c * dt) * e;
    if (this.dist > want) this.dist = want;
    // Back out within a millimetre in a metre: there, so the wheel is followed at once again.
    if (target >= want && want - this.dist < 1e-3 * want) {
      this.dist = want;
      this.vel = 0;
    }
    return this.dist;
  }

  /** Let go: the next step starts where it is told. */
  reset(): void {
    this.dist = NaN;
    this.vel = 0;
    this.want = NaN;
  }
}
