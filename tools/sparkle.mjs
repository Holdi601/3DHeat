/**
 * Flicker under motion: the share of pixels that jump and come back within three frames of a slow, even move.
 * A pixel an edge passes over goes from one colour to the other once; one that sparkles goes there and back.
 */
export function sparkle(a, b, c, by = 24) {
  let n = 0;
  for (let i = 0; i < b.length; i += 4) {
    for (let k = i; k < i + 3; k++) {
      if (b[k] > Math.max(a[k], c[k]) + by || b[k] < Math.min(a[k], c[k]) - by) {
        n++;
        break;
      }
    }
  }
  return n / (b.length / 4);
}
