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
export function tintOf(w: number): { team: boolean; wash: boolean; cut: number; amount: number; person: boolean } {
  const r = w % TINT_CUT;
  const bits = Math.floor(r);
  const f = r - bits;
  return { team: (bits & TINT_TEAM) !== 0, wash: (bits & TINT_WASH) !== 0, cut: Math.floor(w / TINT_CUT) / 255, amount: f > 0.004 ? f : PAINT_WASH, person: f > 0.004 };
}

/**
 * How much of a person's team colour a skin-coloured texel is spared: half. A game model's bare arms are part of its
 * body texture, so the clothing's mark alone cannot leave them out; faces and hair are not washed at all.
 */
export const SKIN_SPARE = 0.5;
/** Skin's hues, as (g - b) / (r - b): from red-brown to yellowish. Edges of the band, soft between each pair. */
export const SKIN_HUE: readonly [number, number, number, number] = [0.1, 0.2, 0.75, 0.9];
/** Skin's saturation, (r - b) / r. */
export const SKIN_SAT: readonly [number, number, number, number] = [0.1, 0.2, 0.65, 0.8];
/** Below this red a texel is too dark to tell (fading in up to the second). */
export const SKIN_DARK: readonly [number, number] = [0.08, 0.15];

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const band = (x: number, e: readonly number[]): number => smooth(e[0], e[1], x) * (1 - smooth(e[2], e[3], x));

/** How skin-like a colour is, 0..1 (the shaders' `skinLike`): red over green over blue, a skin's hue and saturation. */
export function skinLike(c: readonly number[]): number {
  const [r, g, b] = c;
  if (r < g || g < b) return 0;
  const span = r - b;
  if (span <= 1e-4) return 0;
  return band((g - b) / span, SKIN_HUE) * band(span / Math.max(r, 1e-4), SKIN_SAT) * smooth(SKIN_DARK[0], SKIN_DARK[1], r);
}

/** A tint word for a vertex: team, wash, and a cut-out threshold 0..1 (0: none). */
export function tintWord(team: boolean, wash: boolean, cut = 0): number {
  return (team ? TINT_TEAM : 0) + (wash ? TINT_WASH : 0) + TINT_CUT * Math.max(0, Math.min(255, Math.round(cut * 255)));
}

/** A washed paint's colour (`TINT_WASH`), as the shaders make it: `base` mixed with the team's colour at its lightness. */
export function washed(base: readonly number[], team: readonly number[], amount = PAINT_WASH, person = false): [number, number, number] {
  // A person's team colour (a fraction on the word) spares skin-coloured texels by half (`SKIN_SPARE`).
  if (person) amount *= 1 - SKIN_SPARE * skinLike(base);
  const lum = 0.299 * base[0] + 0.587 * base[1] + 0.114 * base[2];
  const k = Math.max(WASH_RANGE[0], Math.min(WASH_RANGE[1], lum * WASH_GAIN));
  return [0, 1, 2].map((c) => base[c] + (Math.min(1, team[c] * k) - base[c]) * amount) as [number, number, number];
}
