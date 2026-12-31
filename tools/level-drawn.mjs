/** The share (%) of two pictures of one view that differs plainly (`check-level-drawn.mjs`): with the level and without. */
export function changedShare(a, b, least = 24) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`pictures of two sizes: ${a.width}x${a.height}, ${b.width}x${b.height}`);
  let n = 0;
  for (let i = 0; i < a.rgba.length; i += 4) if (Math.abs(a.rgba[i] - b.rgba[i]) + Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) + Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) >= least) n++;
  return (n * 400) / a.rgba.length;
}
