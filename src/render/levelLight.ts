/**
 * How a level's textured structures take the mesh light.
 *
 * A structure's texture has no lighting baked in, so it keeps the full key/fill shading (the ground's texture,
 * which has, gets it softened). The texel is sRGB, though: multiplied by the light as it is, a face in shade lost
 * the light's amount squared and more - a game rock of albedo 0.27 in shade came out at 0.07, black next to the
 * ground. Lit in linear light instead (`texel * light ^ (1 / gamma)`, the same as decoding, lighting and encoding
 * again), shade darkens the way the eye expects and sunlit faces stay as they were.
 */

/** The sRGB transfer, as a plain power. */
export const STRUCTURE_LIGHT_GAMMA = 2.2;

/** The exponent the shaders raise the light to, as WGSL/GLSL source. */
export const STRUCTURE_LIGHT_EXPONENT = (1 / STRUCTURE_LIGHT_GAMMA).toFixed(6);

/** The shaders' structure light, in TypeScript: `lum` is the mesh light (brightness included). */
export function structureShade(lum: number, brightness: number): number {
  const bright = Math.max(brightness, 1e-3);
  return bright * Math.max(lum / bright, 0) ** Number(STRUCTURE_LIGHT_EXPONENT);
}
