/**
 * The hole outlines about an eye in the rooms: those near it, with depth, so the holes of the walls in sight are
 * outlined and those behind them are not. From over a level drawn as a plan (`planLook.ts`) likewise, from further off;
 * over a see-through one they are drawn over the picture instead (`FrameParams.topStatic`).
 */

/** From outside the rooms every hole in sight is outlined (the walls in front hide theirs). */
export const RIMS_ALL_M = Infinity;

/**
 * How the hole outlines are drawn this frame: `depth` with the frame's lines, depth tested, so a figure or a wall
 * in front of a hole hides its outline; `over` the picture (`FrameParams.topStatic`), only where no people are
 * drawn and the eye is outside the rooms; else `none`. Over the picture they had gone over the faces of people
 * standing in front of a shot wall.
 */
export function rimsWay(linesMade: boolean, peopleDrawn: boolean, inside: boolean): 'depth' | 'over' | 'none' {
  if (linesMade) return 'depth';
  return inside || peopleDrawn ? 'none' : 'over';
}

/** How far from the eye a hole is outlined: near in the rooms, further over a plan, every one from outside. */
export function rimsReach(inRooms: boolean, plan: boolean): number {
  return inRooms ? RIMS_NEAR_M : plan ? RIMS_ABOVE_M : RIMS_ALL_M;
}

/** How far from the eye a hole is still outlined, metres. */
export const RIMS_NEAR_M = 14;
/** The same from above. */
export const RIMS_ABOVE_M = 120;
/** The list is made again once the eye has gone this far, metres. */
const AGAIN_M = 1.5;
/** Drawn a little nearer than they lie (toward the eye, so nothing moves on the screen): the wall they are the edge of would cover them. */
const NEARER = 0.994;

const STRIDE = 7;
type Lines = { data: Float32Array; count: number };

export class RimsNear {
  private of: Float32Array | null = null;
  private readonly at = [Infinity, 0, 0];
  private reach = 0;
  private near = new Float32Array(0);
  private n = 0;
  private out = new Float32Array(0);

  /** `lines` (seven floats a vertex, two a line) within `reachM` of `eye`, after `count` vertices of `before`; null for neither. */
  after(before: Float32Array | null, count: number, lines: Lines | null, eye: ArrayLike<number>, unitsPerMetre: number, reachM = RIMS_NEAR_M): Lines | null {
    if (!lines) return before ? { data: before, count } : null;
    const far = Math.hypot(eye[0] - this.at[0], eye[1] - this.at[1], eye[2] - this.at[2]);
    if (this.of !== lines.data || this.reach !== reachM || !(far <= AGAIN_M * unitsPerMetre)) {
      this.reach = reachM;
      this.gather(lines, eye, (reachM + AGAIN_M) * unitsPerMetre);
    }
    const need = (count + this.n) * STRIDE;
    if (this.out.length < need) this.out = new Float32Array(need * 2);
    if (before && count) this.out.set(before.subarray(0, count * STRIDE));
    let o = count * STRIDE;
    this.out.set(this.near.subarray(0, this.n * STRIDE), o);
    for (let i = 0; i < this.n; i++, o += STRIDE) for (let k = 0; k < 3; k++) this.out[o + k] = eye[k] + (this.out[o + k] - eye[k]) * NEARER;
    return { data: this.out, count: count + this.n };
  }

  private gather(lines: Lines, eye: ArrayLike<number>, reach: number): void {
    this.of = lines.data;
    for (let k = 0; k < 3; k++) this.at[k] = eye[k];
    if (this.near.length < lines.count * STRIDE) this.near = new Float32Array(lines.count * STRIDE);
    this.n = 0;
    const d = lines.data;
    const r2 = reach * reach;
    for (let i = 0; i + 1 < lines.count; i += 2) {
      const o = i * STRIDE;
      if ((d[o] - eye[0]) ** 2 + (d[o + 1] - eye[1]) ** 2 + (d[o + 2] - eye[2]) ** 2 > r2) continue;
      this.near.set(d.subarray(o, o + 2 * STRIDE), this.n * STRIDE);
      this.n += 2;
    }
  }
}
