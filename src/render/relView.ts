/**
 * Views relative to the camera. A place 850 km from a map's middle is told in steps of 6 cm in 32 bits, and the plain
 * view-projection takes the camera's own 850 km off it only after rounding: a corner before the camera then jumps by
 * pixels as the camera creeps. So every shader takes the camera off a world position first, which is exact beside it,
 * and turns the rest with this view.
 */

/** `viewProj` times a translation by `origin`, folded in double and rounded into `out` (`FrameParams.viewProjRel`). */
export function relView(viewProj: ArrayLike<number>, origin: ArrayLike<number>, out: Float32Array): Float32Array {
  const [x, y, z] = [origin[0]!, origin[1]!, origin[2]!];
  for (let i = 0; i < 12; i++) out[i] = viewProj[i]!;
  for (let r = 0; r < 4; r++) out[12 + r] = viewProj[r]! * x + viewProj[4 + r]! * y + viewProj[8 + r]! * z + viewProj[12 + r]!;
  return out;
}

/** The way back: a view of world places from one relative to `origin`, in double. */
export function worldView(viewProjRel: ArrayLike<number>, origin: ArrayLike<number>): Float64Array {
  const out = Float64Array.from(viewProjRel);
  for (let r = 0; r < 4; r++) out[12 + r] = out[12 + r]! - (out[r]! * origin[0]! + out[4 + r]! * origin[1]! + out[8 + r]! * origin[2]!);
  return out;
}
