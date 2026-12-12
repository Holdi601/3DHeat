/**
 * Row ids sorted by a key a slice at a time (`data/slices.ts`): blocks sorted whole, then merged, with a yield
 * every `step` ids moved. Stable, as `Array.prototype.sort` is, so the order is the one a whole sort gives.
 *
 * Sorted in one step, the events of 165 CS2 matches held a frame 67 ms (FB12-D1), as did a person of millions
 * of rows (`personRowsSteps`).
 */

/** Ids sorted whole a block: about a millisecond. */
export const SORT_BLOCK = 1 << 13;

/** `rows` in place by `key[row]`, ascending, ties in their order. */
export function* sortByKeySteps(
  rows: Uint32Array,
  key: ArrayLike<number>,
  step = 1 << 16,
): Generator<void, void, void> {
  const n = rows.length;
  if (n < 2) return;
  const cmp = (a: number, b: number) => key[a] - key[b];
  let done = 0;
  for (let s = 0; s < n; s += SORT_BLOCK) {
    rows.subarray(s, Math.min(n, s + SORT_BLOCK)).sort(cmp);
    if ((done += SORT_BLOCK) >= step) {
      done = 0;
      yield;
    }
  }
  if (n <= SORT_BLOCK) return;
  let src: Uint32Array = rows;
  let dst: Uint32Array = new Uint32Array(n);
  for (let w = SORT_BLOCK; w < n; w *= 2) {
    for (let lo = 0; lo < n; lo += 2 * w) {
      const mid = Math.min(n, lo + w);
      const hi = Math.min(n, lo + 2 * w);
      let i = lo;
      let j = mid;
      for (let k = lo; k < hi; k++) {
        // The left one on a tie (or a key that compares to nothing): stable.
        if (j >= hi || (i < mid && !(key[src[j]] < key[src[i]])))
          dst[k] = src[i++];
        else dst[k] = src[j++];
        if (++done >= step) {
          done = 0;
          yield;
        }
      }
    }
    const t = src;
    src = dst;
    dst = t;
  }
  if (src !== rows) rows.set(src);
}
