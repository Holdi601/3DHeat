/**
 * The ground grid's lines, quiet (DESIGN.md RA-21): where no level is loaded the grid is the only ground, and the
 * strong lines of before (grey at half to most opacity, red and blue centre lines) drew a black chequer that read as
 * the map itself. Now they only hint at the scale, as the mock's ground does; every tenth line a little stronger, the
 * centre lines as neutral as the rest. The coloured axis needles are their own switch (`showAxes`, off by default).
 *
 * [grey, opacity] for each kind. The desktop viewport builds the same lines (`ensure_grid` in
 * native/crates/viewport/src/renderer.rs), with these numbers (quietGround.test.ts).
 */
export const GROUND_LINES = {
  minor: [0.2, 0.16],
  major: [0.27, 0.3],
  centre: [0.3, 0.38],
} as const;
