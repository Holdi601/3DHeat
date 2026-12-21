/**
 * A squadron flies as its planes: which of them are up at a moment (`data/squadrons.ts`) and where each flies
 * about the leader, whose track the data has. The data does not say where the wingmen are, only how many: they
 * are drawn in a vic behind it, close enough to read as one flight and far enough apart not to touch.
 */

/** Spacing in figure lengths: to the side and back a rank, and how far below the leader each rank flies. */
const SIDE = 1.5;
const BACK = 1.1;
const DOWN = 0.12;

/**
 * Where wingman `k` (1 up) flies from the leader (x, y, z into `out`), for planes `length` long (any unit) and a
 * leader flying the way (`fx`, `fz`) over the ground, any length. Odd ones to the right, even ones to the left, a rank
 * further back each pair; level whatever the leader's pitch and bank, so a turn does not swing them up and down.
 */
export function wingmanOffset(k: number, length: number, fx: number, fz: number, out: number[]): number[] {
  const rank = (k + 1) >> 1;
  const l = Math.hypot(fx, fz) || Infinity;
  const back = (-BACK * rank * length) / l;
  const side = ((k & 1 ? 1 : -1) * SIDE * rank * length) / l;
  // Right of the way (x, z) is (-z, x): y is up, a unit's right its forward crossed with up.
  out[0] = fx * back - fz * side;
  out[1] = -DOWN * rank * length;
  out[2] = fz * back + fx * side;
  return out;
}

/** Most planes one squadron is drawn as: past any the games fly (12 in World of Warships). */
export const MAX_PLANES = 24;
