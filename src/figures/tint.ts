/**
 * How a figure mesh vertex takes the team's colour: its tint word (float 11
 * of a mesh vertex, `instances.ts`), for the shaders (`figureShaders.ts`) and
 * the CPU reference (`expand`).
 *
 * - `TINT_TEAM`: the vertex's colour is a shade, times the team's colour - every
 *   built figure's team part, and a pack model without materials.
 * - `TINT_WASH`: a pack model's paint (`extras.kind` "paint", or every body
 *   material of a model that marks none): drawn in the game's colours with a
 *   hint of the team's (`PAINT_WASH`), so the model stays recognisable, its
 *   camouflage readable as light and dark, and the team shows at any distance. Glass, lights, tracks and
 *   decals keep the game's colours.
 * - From `TINT_CUT` up, the word carries a cut-out's alpha threshold (glTF
 *   `MASK`), in 255ths: texels below it are not drawn.
 */

export const TINT_TEAM = 1;
export const TINT_WASH = 2;
/** The word holds a cut-out's threshold (255ths) as multiples of this. */
export const TINT_CUT = 8;

/**
 * How much of a washed paint is the team's colour (0: the game's, 1: the team's alone). 0.22 until 2026-12-12: with
 * the models' textures on, the sides were hard to tell apart (FB12-M3); at 0.35 a texture keeps about two thirds of
 * its contrast.
 */
export const PAINT_WASH = 0.35;
/** The team's colour on washed paint is scaled by the paint's lightness times this, kept within `WASH_RANGE`. */
export const WASH_GAIN = 2.4;
/** The least of it (0.35 until 2026-12-12): dark camouflage shows its team too. */
export const WASH_RANGE: readonly [number, number] = [0.45, 1];

/**
 * A tint word's parts. A washed word's fraction, where it has one, is how much of the team's colour it takes (a
 * person's team colour strength, `personRig.ts` `personTint`); none, `PAINT_WASH`.
 */
export function tintOf(w: number): { team: boolean; wash: boolean; cut: number; amount: number } {
  const r = w % TINT_CUT;
  const bits = Math.floor(r);
  const f = r - bits;
  return { team: (bits & TINT_TEAM) !== 0, wash: (bits & TINT_WASH) !== 0, cut: Math.floor(w / TINT_CUT) / 255, amount: f > 0.004 ? f : PAINT_WASH };
}

/** A tint word for a vertex: team, wash, and a cut-out threshold 0..1 (0: none). */
export function tintWord(team: boolean, wash: boolean, cut = 0): number {
  return (team ? TINT_TEAM : 0) + (wash ? TINT_WASH : 0) + TINT_CUT * Math.max(0, Math.min(255, Math.round(cut * 255)));
}

/** A washed paint's colour (`TINT_WASH`), as the shaders make it: `base` mixed with the team's colour at its lightness. */
export function washed(base: readonly number[], team: readonly number[], amount = PAINT_WASH): [number, number, number] {
  const lum = 0.299 * base[0] + 0.587 * base[1] + 0.114 * base[2];
  const k = Math.max(WASH_RANGE[0], Math.min(WASH_RANGE[1], lum * WASH_GAIN));
  return [0, 1, 2].map((c) => base[c] + (Math.min(1, team[c] * k) - base[c]) * amount) as [number, number, number];
}
